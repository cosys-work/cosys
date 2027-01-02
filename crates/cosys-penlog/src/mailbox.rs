//! One person's own devices, passing a log to each other through a store that none of them has to trust
//!. It keeps two things, both sealed under a key that only those devices have:
//!
//! - **tiles**, under the names and bytes that `encrypted` in `@cosys/penlog` gives them;
//! - **key sheets**, each with the keys of some records. A sheet never changes. When one of its records is redacted, a
//!   sheet without that key is put beside it and the old one is removed, so the key leaves the store too.
//!
//! Two devices that tidy one sheet at once write the same sheet, or two that the next one to come makes smaller. So
//! nobody has to be asked first, and what is left is the keys that nobody redacted.
//!
//! The key is either one that the devices were given, or one that they hand to each other, so that a device that is out reads
//! nothing newer (`ring.rs`).
//!
//! The keeper sees how many tiles and sheets there are, their sizes and when they came. One that kept a copy of a removed
//! sheet still cannot open it. Whoever has both that copy and the person's key can.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::sync::{Arc, Mutex};

use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::disk::hmac;
use crate::engine::lock;
use crate::interest::Interest;
use crate::log::{Fitting, Log, LogError, Place, Progress, Pulled};
use crate::remote::{Remote, Source, Tail};
use crate::ring::{is_hand_over, Device, Ring, Standing};
use crate::sealed::Key;
use crate::signed::{hex, unhex};
use crate::tile::Tile;
use crate::vault::Keys;

/// What the name of a key sheet begins with. A tile's name is hex and never has it.
pub(crate) const SHEET: &str = "k-";
/// Whose mailbox it is, kept under a name of its own.
const OWNER: &str = "owner";
/// After this many calls of `sync` the mailbox is compared whole again. Its keeper may have put it back as it was some time ago, and
/// nothing in a listing of what is new says so.
const COMPARED_EACH: usize = 100;
/// Keys in one sheet, at most.
pub(crate) const ON_A_SHEET: usize = 1024;

/// A store that keeps bytes under names and can forget them, such as [`Couch`](crate::Couch).
pub trait Keeper {
    fn list(&self) -> Result<Vec<String>, String>;
    /// The names that came after a point and are still there. One that keeps no such order is listed whole.
    fn since(&self, _after: Option<&str>) -> Result<Tail, String> {
        Ok(Tail { names: self.list()?, up_to: None, whole: true, takes: Default::default() })
    }
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String>;
    /// Whether it has the name. Every sync asks it once, so one that can say so without sending the bytes should.
    fn has(&self, name: &str) -> Result<bool, String> {
        Ok(self.get(name)?.is_some())
    }
    /// Keeps bytes under a name. The same name is only ever given the same bytes, so writing it again changes nothing.
    fn put(&self, name: &str, bytes: &[u8]) -> Result<(), String>;
    /// Forgets a name and its bytes. One that is not there is no error.
    fn remove(&self, name: &str) -> Result<(), String>;
}

/// Seals bytes so that every device gives the same content the same name and the same bytes. The nonce follows
/// from the name, and the name from the content, so no nonce is used for two contents.
pub(crate) struct Cover {
    names: Zeroizing<[u8; 32]>,
    nonces: Zeroizing<[u8; 32]>,
    bytes: XChaCha20Poly1305,
}

impl Cover {
    pub(crate) fn new(key: &Key, of: [&str; 3]) -> Cover {
        let part = |use_of: &str| Zeroizing::new(hmac(key.as_bytes(), format!("penlog/1 {use_of}").as_bytes()));
        Cover { names: part(of[0]), nonces: part(of[1]), bytes: XChaCha20Poly1305::new(&(*part(of[2])).into()) }
    }
    pub(crate) fn name(&self, content: &str) -> String {
        hex(&hmac(&self.names, content.as_bytes()))
    }
    fn nonce(&self, name: &str) -> XNonce {
        let whole = hmac(&self.nonces, name.as_bytes());
        let nonce: [u8; 24] = whole[..24].try_into().expect("24 bytes of 32");
        nonce.into()
    }
    pub(crate) fn seal(&self, name: &str, msg: &[u8]) -> Result<Vec<u8>, String> {
        self.bytes.encrypt(&self.nonce(name), Payload { msg, aad: name.as_bytes() }).map_err(|_| "it is too long to seal".into())
    }
    pub(crate) fn open(&self, name: &str, msg: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
        self.bytes.decrypt(&self.nonce(name), Payload { msg, aad: name.as_bytes() }).ok().map(Zeroizing::new)
    }
}

/// What one key of a mailbox seals.
struct Covers {
    tiles: Cover,
    sheets: Cover,
}

impl Covers {
    fn new(key: &Key) -> Covers {
        Covers { tiles: Cover::new(key, ["names", "nonces", "tiles"]), sheets: Cover::new(key, ["sheet-names", "sheet-nonces", "sheets"]) }
    }
}

/// The keys of a mailbox, by their hex.
#[derive(Default)]
struct Held {
    covers: BTreeMap<String, Arc<Covers>>,
    /// What to seal with. A device that was handed no key has none.
    own: Option<Arc<Covers>>,
}

impl Held {
    fn cover(&mut self, key: &str) -> Arc<Covers> {
        let made = || Arc::new(Covers::new(&Key::from_bytes(unhex(key).expect("a hand-over has keys of 32 bytes"))));
        self.covers.entry(key.to_owned()).or_insert_with(made).clone()
    }
}

/// A person's mailbox: a keeper, and the key that the person's devices share or this device's own.
pub struct Mailbox<'k> {
    keeper: &'k dyn Keeper,
    held: Mutex<Held>,
    ring: Option<Mutex<Ring>>,
    /// The hand-overs that the last listing found.
    rings: Mutex<Vec<String>>,
    /// The sheets that the last listing named.
    came: Mutex<Vec<String>>,
    /// The sheets that were put there since the last call of `sync`.
    left: Mutex<Vec<String>>,
    /// The tiles that the last listing named, and whether that was all there are.
    listed: Mutex<(HashSet<String>, bool)>,
}

const NO_KEY: &str = "no device has handed this one the key of the mailbox";

impl<'k> Mailbox<'k> {
    /// For devices that share a key.
    pub fn new(keeper: &'k dyn Keeper, key: &Key) -> Mailbox<'k> {
        let mut held = Held::default();
        held.own = Some(held.cover(&hex(key.as_bytes())));
        Mailbox { held: Mutex::new(held), ..Mailbox::empty(keeper) }
    }
    /// For a device that has a key of its own. The devices that belong hand each other the key of the mailbox, and one that
    /// is out reads nothing newer.
    pub fn of_device(keeper: &'k dyn Keeper, device: Device) -> Mailbox<'k> {
        Mailbox { ring: Some(Mutex::new(Ring::new(device))), ..Mailbox::empty(keeper) }
    }
    fn empty(keeper: &'k dyn Keeper) -> Mailbox<'k> {
        Mailbox {
            keeper,
            held: Mutex::default(),
            ring: None,
            rings: Mutex::default(),
            came: Mutex::default(),
            left: Mutex::default(),
            listed: Mutex::default(),
        }
    }

    /// Takes a store that nobody uses, and says whether it is this person's now. Two people in one store would each
    /// find the other's tiles refused, and its keeper would see that they belong together. A device with a key of its own
    /// finds it taken until another has handed it a key.
    pub fn claim(&self) -> Result<bool, String> {
        if self.ring.is_some() {
            let names = self.keeper.list()?;
            self.open(&names)?;
            if names.is_empty() {
                self.settle()?;
            }
            return Ok(!lock(&self.held).covers.is_empty());
        }
        let own = self.own()?;
        // Asked first: not every store leaves alone what is there.
        if self.keeper.get(OWNER)?.is_none() {
            self.keeper.put(OWNER, &own.sheets.seal(OWNER, &[])?)?;
        }
        let held = self.keeper.get(OWNER)?.ok_or("it did not keep what it was given")?;
        Ok(own.sheets.open(OWNER, &held).is_some())
    }

    fn own(&self) -> Result<Arc<Covers>, String> {
        lock(&self.held).own.clone().ok_or_else(|| NO_KEY.into())
    }
    /// Reads the hand-overs among these names, and notes those that are there.
    fn open(&self, names: &[String]) -> Result<(), String> {
        let Some(ring) = &self.ring else { return Ok(()) };
        let mut ring = lock(ring);
        let mut there = BTreeSet::new();
        for name in names.iter().filter(|name| is_hand_over(name)) {
            if !ring.has(name) {
                let Some(bytes) = self.keeper.get(name)? else { continue };
                ring.learn(name, &bytes);
            }
            there.insert(name.clone());
        }
        let mut held = lock(&self.held);
        for key in ring.keys() {
            held.cover(key);
        }
        *lock(&self.rings) = there.into_iter().collect();
        Ok(())
    }
    /// Settles what to seal with from now on, and hands it to the devices that lack it.
    fn settle(&self) -> Result<Standing, String> {
        let Some(ring) = &self.ring else { return Ok(Standing::In) };
        let mut ring = lock(ring);
        lock(&self.held).own = None;
        let members = match ring.standing() {
            Ok(members) => members,
            Err(standing) => return Ok(standing),
        };
        let (key, hand_over) = ring.to_use(&members)?;
        if let Some((name, bytes)) = hand_over {
            self.keeper.put(&name, &bytes)?;
            ring.learn(&name, &bytes);
            let mut rings = lock(&self.rings);
            rings.push(name);
            rings.sort();
        }
        let mut held = lock(&self.held);
        held.own = Some(held.cover(&key));
        Ok(Standing::In)
    }

    /// The names that a tile may be kept under, the one that it gets now first.
    fn names_of(&self, tile: &str) -> Vec<String> {
        let held = lock(&self.held);
        let others = held.covers.values().filter(|x| !held.own.as_ref().is_some_and(|own| Arc::ptr_eq(own, x)));
        held.own.iter().chain(others).map(|x| x.tiles.name(tile)).collect()
    }
    fn opened(&self, of: fn(&Covers) -> &Cover, name: &str, sealed: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
        lock(&self.held).covers.values().find_map(|x| of(x).open(name, sealed))
    }

    fn put_sheet(&self, keys: &Keys) -> Result<String, LogError> {
        let sheet = write_sheet(keys).ok_or(LogError::Damaged)?;
        let own = self.own().map_err(LogError::Remote)?;
        let name = format!("{SHEET}{}", own.sheets.name(&hex(&Sha256::digest(&*sheet))));
        own.sheets.seal(&name, &sheet).and_then(|sealed| self.keeper.put(&name, &sealed)).map_err(LogError::Remote)?;
        lock(&self.left).push(name.clone());
        Ok(name)
    }
    /// The keys of a sheet. The outer `None` is for one that is gone, the inner for one that these devices did not write.
    fn sheet(&self, name: &str) -> Result<Option<Option<Keys>>, LogError> {
        let sealed = self.keeper.get(name).map_err(LogError::Remote)?;
        Ok(sealed.map(|sealed| self.opened(|x| &x.sheets, name, &sealed).and_then(|sheet| read_sheet(&sheet))))
    }
    fn all_sheets(&self) -> Result<BTreeSet<String>, LogError> {
        let names = self.keeper.list().map_err(LogError::Remote)?;
        Ok(names.into_iter().filter(|name| is_sheet(name)).collect())
    }
}

pub(crate) fn is_tile(name: &str) -> bool {
    unhex(name).is_some()
}
pub(crate) fn is_sheet(name: &str) -> bool {
    name.strip_prefix(SHEET).is_some_and(is_tile)
}

/// How many bytes of a step are noted for each key of a sheet. Two that begin alike cost a sheet that is read for nothing.
const FIRST: usize = 8;
fn first_of(step: &str) -> Option<[u8; FIRST]> {
    unhex(step)?[..FIRST].try_into().ok()
}
fn steps_on(keys: &Keys) -> Vec<u8> {
    keys.keys().filter_map(|step| first_of(step)).flatten().collect()
}

/// The step that names each key, and the key: 64 bytes for each, in the order of the names.
pub(crate) fn write_sheet(keys: &Keys) -> Option<Zeroizing<Vec<u8>>> {
    let mut out = Zeroizing::new(Vec::with_capacity(keys.len() * 64));
    for (step, key) in keys {
        out.extend_from_slice(&unhex(step)?);
        out.extend_from_slice(key.as_bytes());
    }
    Some(out)
}
pub(crate) fn read_sheet(sheet: &[u8]) -> Option<Keys> {
    let (pairs, rest) = sheet.as_chunks::<64>();
    let read = |pair: &[u8; 64]| {
        let mut key = Zeroizing::new([0; 32]);
        key.copy_from_slice(&pair[32..]);
        (hex(&pair[..32]), Key::from_bytes(*key))
    };
    rest.is_empty().then(|| pairs.iter().map(read).collect())
}

impl Source for Mailbox<'_> {
    fn name_of(&self, tile: &str) -> String {
        self.names_of(tile).into_iter().next().unwrap_or_default()
    }
    fn may_name(&self, tile: &str, name: &str) -> bool {
        self.names_of(tile).iter().any(|other| other == name)
    }
    fn list(&self) -> Result<Vec<String>, String> {
        Ok(self.keeper.list()?.into_iter().filter(|name| is_tile(name)).collect())
    }
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
        // What these devices did not write is given as no tile, so it is refused alone and the rest still come.
        Ok(self.keeper.get(name)?.map(|sealed| self.opened(|x| &x.tiles, name, &sealed).map_or_else(Vec::new, |tile| tile.to_vec())))
    }
    fn since(&self, after: Option<&str>, _: Option<&Interest>) -> Result<Tail, String> {
        let mut tail = self.keeper.since(after)?;
        if self.ring.is_some() {
            // Read before the tiles, since a key is handed over before anything is sealed with it.
            let known = std::mem::take(&mut *lock(&self.rings));
            self.open(&[known, tail.names.clone()].concat())?;
            if lock(&self.held).covers.is_empty() && tail.names.iter().any(|name| is_tile(name) || is_sheet(name)) {
                tail = Tail { names: Vec::new(), up_to: after.map(str::to_owned), whole: false, ..tail };
            }
        }
        *lock(&self.came) = tail.names.iter().filter(|name| is_sheet(name)).cloned().collect();
        let tiles: Vec<String> = tail.names.into_iter().filter(|name| is_tile(name)).collect();
        *lock(&self.listed) = (tiles.iter().cloned().collect(), tail.whole);
        Ok(Tail { names: tiles, ..tail })
    }
}

impl Remote for Mailbox<'_> {
    fn put(&self, tile: &str, bytes: &[u8]) -> Result<(), String> {
        let own = self.own()?;
        let name = own.tiles.name(tile);
        self.keeper.put(&name, &own.tiles.seal(&name, bytes)?)
    }
}

/// How far a log has read a mailbox. As with a [`Place`], losing it costs a full read and misses nothing.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Reached {
    pub place: Place,
    /// Sheets to read again, since a record they name was not held yet.
    pub sheets: Vec<String>,
    /// Sheets that need not be read when they are next listed: those that this device left itself, and for a mailbox
    /// that is listed whole each time, those it has read.
    pub known: Vec<String>,
    /// How many moves of keys the log had when the sheets were last tidied.
    pub moves: usize,
    /// The point of this log up to which the mailbox has every tile, so that only what came since is compared.
    pub left: Option<String>,
    /// The name there of one of the last of those tiles. While the mailbox has it, it is taken to have the others.
    pub mark: Option<String>,
    /// How many calls ago the mailbox was compared whole.
    pub since_whole: usize,
    /// The hand-overs of keys that were found there, for devices that each have a key of their own.
    pub rings: Vec<String>,
}

impl Reached {
    pub fn to_json(&self) -> Value {
        let mut out = json!({ "place": self.place.to_json(), "sheets": self.sheets, "known": self.known, "moves": self.moves, "left": self.left, "mark": self.mark, "sinceWhole": self.since_whole });
        if !self.rings.is_empty() {
            out["rings"] = json!(self.rings);
        }
        out
    }
    pub fn from_json(value: &Value) -> Option<Reached> {
        let names = |of: &str| value.get(of)?.as_array()?.iter().map(|x| x.as_str().map(str::to_owned)).collect::<Option<Vec<_>>>();
        let moves = usize::try_from(value.get("moves")?.as_u64()?).ok()?;
        // An earlier version left these out.
        let name = |of: &str| value.get(of).and_then(Value::as_str).map(str::to_owned);
        let (left, mark) = (name("left"), name("mark"));
        let since_whole = value.get("sinceWhole").and_then(Value::as_u64).and_then(|n| usize::try_from(n).ok()).unwrap_or(0);
        let rings = names("rings").unwrap_or_default();
        Some(Reached { rings, place: Place::from_json(value.get("place")?)?, sheets: names("sheets")?, known: names("known")?, moves, left, mark, since_whole })
    }
}

/// What passed between a log and a mailbox.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Synced {
    /// What came in. A sheet that these devices did not write is among what was refused.
    pub pulled: Pulled,
    /// Keys that came in.
    pub keys: usize,
    /// Tiles that went out.
    pub sent: usize,
    /// Whether this device may leave anything there. One that may not has only read.
    pub standing: Standing,
    /// What to give the next call.
    pub reached: Reached,
}

/// What the sheets of a mailbox gave.
#[derive(Default)]
struct SheetsRead {
    /// Those that are not in the vault yet.
    fitting: Fitting,
    /// Those that are, each once: a sheet may be looked at again.
    keys: BTreeSet<String>,
    /// Whether one holds a key that has gone.
    untidy: bool,
    /// What is on those that were read, to be noted here.
    on: BTreeMap<String, Vec<u8>>,
    /// Those that these devices did not write, and why they are refused.
    strange: Vec<(String, String)>,
    /// The last one, when it was read before its records came.
    early: Option<(String, Keys)>,
}

impl Log {
    /// Brings this log and a mailbox level: takes in the records and keys that the person's other devices left, takes the
    /// keys of redacted records out of it, and leaves there what this device has. Safe to repeat, and to stop
    /// halfway. **Only for devices that may read all of this log,** since every key that is held goes with its record.
    pub fn sync(&self, mailbox: &Mailbox, reached: Option<&Reached>) -> Result<Synced, LogError> {
        self.sync_and_tell(mailbox, reached, &mut |_| ())
    }

    /// The same, and tells after each share that came in how far it is. The newest come first, and their keys with them, so
    /// that a new device can show them while the rest is on its way.
    pub fn sync_and_tell(
        &self,
        mailbox: &Mailbox,
        reached: Option<&Reached>,
        progress: &mut dyn FnMut(Progress),
    ) -> Result<Synced, LogError> {
        let before = reached.cloned().unwrap_or_default();
        let mut out = Synced::default();
        let mut read = SheetsRead::default();
        // Without a point, a listing names those that are known again.
        let to_read = || -> Vec<String> {
            let old = |name: &&String| before.known.contains(name) || before.sheets.contains(name);
            let came = lock(&mailbox.came);
            before.sheets.iter().chain(came.iter().filter(|name| !old(name))).cloned().collect()
        };
        let mut sheets = None;
        lock(&mailbox.rings).clone_from(&before.rings);
        out.pulled = self.pull_in_shares(mailbox, Some(&before.place), &mut |now| {
            let sheets = sheets.get_or_insert_with(to_read);
            // Up to the first that names a record which has not come.
            while let Some(name) = sheets.last() {
                if !self.take_sheet(mailbox, name, &mut read)? {
                    break;
                }
                sheets.pop();
            }
            read.keys.extend(self.put_away(&mut read.fitting)?);
            progress(now);
            Ok(())
        })?;
        for name in sheets.unwrap_or_else(to_read) {
            if !self.take_sheet(mailbox, &name, &mut read)? {
                out.reached.sheets.push(name);
            }
        }
        read.keys.extend(self.put_away(&mut read.fitting)?);
        out.keys = read.keys.len();
        self.sent(std::iter::empty(), std::mem::take(&mut read.on))?;
        if mailbox.ring.is_some() {
            // To be read again: this device may yet be handed the key.
            out.reached.sheets.extend(read.strange.iter().map(|(name, _)| name.clone()));
        }
        out.pulled.refused.append(&mut read.strange);
        let came = std::mem::take(&mut *lock(&mailbox.came));
        if out.pulled.place.of.is_none() {
            out.reached.known.extend(came);
        }
        lock(&mailbox.left).clear();
        out.standing = mailbox.settle().map_err(LogError::Remote)?;
        out.reached.rings = std::mem::take(&mut *lock(&mailbox.rings));
        out.reached.place = out.pulled.place.clone();
        if out.standing != Standing::In {
            let Reached { moves, left, mark, since_whole, .. } = before;
            out.reached = Reached { moves, left, mark, since_whole, ..out.reached };
            return Ok(out);
        }

        let (there, whole) = std::mem::take(&mut *lock(&mailbox.listed));
        // A mailbox that was lost, or put back as it was before the last tile, is given all it lacks, and may have keys again
        // that were taken out of it.
        let stands = match &before.mark {
            Some(mark) if !whole && before.since_whole + 1 < COMPARED_EACH => mailbox.keeper.has(mark).map_err(LogError::Remote)?,
            _ => false,
        };
        let moves = self.moves();
        if read.untidy || moves != before.moves || !(whole || stands) {
            // What this device put there itself is not read again, unless a key in it was never taken.
            out.reached.sheets.append(&mut self.tidy(mailbox)?);
        }
        let (sent, up_to) = match self.came_since(before.left.as_deref().filter(|_| stands))? {
            Some((came, up_to)) => {
                out.reached.since_whole = before.since_whole + 1;
                out.reached.mark = before.mark.clone();
                let new: Vec<String> = came.into_iter().filter(|id| !mailbox.names_of(id).iter().any(|name| there.contains(name))).collect();
                (self.tiles(&new)?, up_to)
            }
            None => {
                // Read first. What is written meanwhile is then compared by the next call.
                let (newest, up_to) = self.newest()?;
                let there = if whole { there } else { mailbox.list().map_err(LogError::Remote)?.into_iter().collect() };
                let names = newest.map(|id| mailbox.names_of(&id)).unwrap_or_default();
                out.reached.mark = names.iter().find(|name| there.contains(*name)).or(names.first()).cloned();
                (self.unsent(|id| mailbox.names_of(id).iter().any(|name| there.contains(name)))?, up_to)
            }
        };
        out.sent = self.leave(mailbox, &sent)?;
        out.reached.left = up_to;
        if let Some(last) = sent.last() {
            out.reached.mark = Some(mailbox.name_of(&last.id));
        }
        let again: HashSet<&String> = out.reached.sheets.iter().collect();
        out.reached.known.extend(std::mem::take(&mut *lock(&mailbox.left)).into_iter().filter(|name| !again.contains(name)));
        out.reached.moves = moves;
        Ok(out)
    }

    /// Takes the keys of a sheet, and says whether that is all of them: not while a record that it names has not come.
    fn take_sheet(&self, mailbox: &Mailbox, name: &str, read: &mut SheetsRead) -> Result<bool, LogError> {
        let keys = match read.early.take() {
            Some((held, keys)) if held == name => keys,
            _ => match mailbox.sheet(name)? {
                Some(Some(keys)) => keys,
                // Another device has just put a smaller one in its place, which the next call finds.
                None => return Ok(true),
                Some(None) => {
                    read.strange.push((name.to_owned(), "it is not a sheet of these devices".into()));
                    return Ok(true);
                }
            },
        };
        read.on.insert(name.to_owned(), steps_on(&keys));
        let (mut fitting, refused) = self.fitting(&keys)?;
        read.fitting.append(&mut fitting);
        let said = self.gone(&refused)?;
        read.untidy |= !said.gone.is_empty();
        let whole = said.unknown.is_empty();
        if !whole {
            read.early = Some((name.to_owned(), keys));
        }
        Ok(whole)
    }

    /// Takes every key that was redacted or has moved on out of the mailbox's sheets. Gives the sheets that it put there with
    /// a key that is not held here: its record has not come, or the sheet came after this device had read the others.
    fn tidy(&self, mailbox: &Mailbox) -> Result<Vec<String>, LogError> {
        let mut again = Vec::new();
        let closed = self.closed_steps()?;
        let firsts: HashSet<[u8; FIRST]> = closed.iter().filter_map(|step| first_of(step)).collect();
        let names: Vec<String> = mailbox.all_sheets()?.into_iter().collect();
        let mut on = BTreeMap::new();
        for (name, noted) in names.iter().zip(self.on_sheets(&names)?) {
            // A sheet never changes under its name, so one that has nothing closed on it need not be read.
            if noted.is_some_and(|steps| !steps.as_chunks().0.iter().any(|first| firsts.contains(first))) {
                continue;
            }
            let Some(Some(mut keys)) = mailbox.sheet(name)? else { continue };
            on.insert(name.clone(), steps_on(&keys));
            let gone = self.gone(&keys.keys().filter(|step| closed.contains(*step)).cloned().collect::<Vec<_>>())?.gone;
            if gone.is_empty() {
                continue;
            }
            for step in &gone {
                keys.remove(step);
            }
            // The smaller one first: stopped between the two, no key is lost, and the next call goes on.
            if !keys.is_empty() {
                let smaller = mailbox.put_sheet(&keys)?;
                on.insert(smaller.clone(), steps_on(&keys));
                if !self.holds_all(&keys)? {
                    again.push(smaller);
                }
            }
            mailbox.keeper.remove(name).map_err(LogError::Remote)?;
        }
        self.sent(std::iter::empty(), on)?;
        Ok(again)
    }

    /// Leaves these tiles, each after the keys of its records, so that whoever finds the one finds the other.
    fn leave(&self, mailbox: &Mailbox, tiles: &[std::sync::Arc<Tile>]) -> Result<usize, LogError> {
        let mut rest = tiles;
        while !rest.is_empty() {
            let mut records = 0;
            let fit = rest.iter().take_while(|tile| {
                records += tile.records.len();
                records <= ON_A_SHEET
            });
            let (now, later) = rest.split_at(fit.count().max(1));
            let keys: Vec<_> = self.keys_in(now.iter().map(|tile| &**tile))?.into_iter().collect();
            let mut on = BTreeMap::new();
            for some in keys.chunks(ON_A_SHEET) {
                let some = some.iter().cloned().collect();
                on.insert(mailbox.put_sheet(&some)?, steps_on(&some));
            }
            for tile in now {
                mailbox.put(&tile.id, &tile.bytes).map_err(LogError::Remote)?;
            }
            self.sent(now.iter().map(|tile: &std::sync::Arc<Tile>| mailbox.name_of(&tile.id)), on)?;
            rest = later;
        }
        Ok(tiles.len())
    }
}

/// In memory, for tests.
#[derive(Default)]
pub struct MemoryKeeper(Mutex<Vec<(String, Option<Vec<u8>>)>>);

impl Keeper for MemoryKeeper {
    fn list(&self) -> Result<Vec<String>, String> {
        Ok(self.since(None)?.names)
    }
    fn since(&self, after: Option<&str>) -> Result<Tail, String> {
        let held = lock(&self.0);
        let from = after.and_then(|n| n.parse::<usize>().ok()).filter(|n| *n <= held.len());
        let names = held[from.unwrap_or(0)..].iter().filter(|(_, bytes)| bytes.is_some()).map(|(name, _)| name.clone());
        Ok(Tail { names: names.collect(), up_to: Some(held.len().to_string()), whole: from.is_none(), takes: Default::default() })
    }
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
        Ok(lock(&self.0).iter().find(|(held, bytes)| held == name && bytes.is_some()).and_then(|(_, bytes)| bytes.clone()))
    }
    fn put(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        let mut held = lock(&self.0);
        if held.iter().all(|(other, bytes)| other != name || bytes.is_none()) {
            held.push((name.to_owned(), Some(bytes.to_vec())));
        }
        Ok(())
    }
    fn remove(&self, name: &str) -> Result<(), String> {
        for (held, bytes) in lock(&self.0).iter_mut() {
            if held == name {
                *bytes = None;
            }
        }
        Ok(())
    }
}
