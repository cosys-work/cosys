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
//! The keeper sees how many tiles and sheets there are, their sizes and when they came. One that kept a copy of a removed
//! sheet still cannot open it. Whoever has both that copy and the person's key can.

use std::collections::{BTreeSet, HashSet};
use std::sync::Mutex;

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
use crate::sealed::Key;
use crate::signed::{hex, unhex};
use crate::tile::Tile;
use crate::vault::Keys;

/// What the name of a key sheet begins with. A tile's name is hex and never has it.
const SHEET: &str = "k-";
/// Whose mailbox it is, kept under a name of its own.
const OWNER: &str = "owner";
/// Keys in one sheet, at most.
const ON_A_SHEET: usize = 1024;

/// A store that keeps bytes under names and can forget them, such as [`Couch`](crate::Couch).
pub trait Keeper {
    fn list(&self) -> Result<Vec<String>, String>;
    /// The names that came after a point and are still there. One that keeps no such order is listed whole.
    fn since(&self, _after: Option<&str>) -> Result<Tail, String> {
        Ok(Tail { names: self.list()?, up_to: None, whole: true, takes: Default::default() })
    }
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String>;
    /// Keeps bytes under a name. The same name is only ever given the same bytes, so writing it again changes nothing.
    fn put(&self, name: &str, bytes: &[u8]) -> Result<(), String>;
    /// Forgets a name and its bytes. One that is not there is no error.
    fn remove(&self, name: &str) -> Result<(), String>;
}

/// Seals bytes so that every device gives the same content the same name and the same bytes. The nonce follows
/// from the name, and the name from the content, so no nonce is used for two contents.
struct Cover {
    names: Zeroizing<[u8; 32]>,
    nonces: Zeroizing<[u8; 32]>,
    bytes: XChaCha20Poly1305,
}

impl Cover {
    fn new(key: &Key, of: [&str; 3]) -> Cover {
        let part = |use_of: &str| Zeroizing::new(hmac(key.as_bytes(), format!("penlog/1 {use_of}").as_bytes()));
        Cover { names: part(of[0]), nonces: part(of[1]), bytes: XChaCha20Poly1305::new(&(*part(of[2])).into()) }
    }
    fn name(&self, content: &str) -> String {
        hex(&hmac(&self.names, content.as_bytes()))
    }
    fn nonce(&self, name: &str) -> XNonce {
        let whole = hmac(&self.nonces, name.as_bytes());
        let nonce: [u8; 24] = whole[..24].try_into().expect("24 bytes of 32");
        nonce.into()
    }
    fn seal(&self, name: &str, msg: &[u8]) -> Result<Vec<u8>, String> {
        self.bytes.encrypt(&self.nonce(name), Payload { msg, aad: name.as_bytes() }).map_err(|_| "it is too long to seal".into())
    }
    fn open(&self, name: &str, msg: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
        self.bytes.decrypt(&self.nonce(name), Payload { msg, aad: name.as_bytes() }).ok().map(Zeroizing::new)
    }
}

/// A person's mailbox: a keeper, and the key that the person's devices share.
pub struct Mailbox<'k> {
    keeper: &'k dyn Keeper,
    tiles: Cover,
    sheets: Cover,
    /// The sheets that the last listing named.
    came: Mutex<Vec<String>>,
    /// The sheets that were put there since the last call of `sync`.
    left: Mutex<Vec<String>>,
}

impl<'k> Mailbox<'k> {
    pub fn new(keeper: &'k dyn Keeper, key: &Key) -> Mailbox<'k> {
        Mailbox {
            keeper,
            tiles: Cover::new(key, ["names", "nonces", "tiles"]),
            sheets: Cover::new(key, ["sheet-names", "sheet-nonces", "sheets"]),
            came: Mutex::default(),
            left: Mutex::default(),
        }
    }

    /// Takes a store that nobody uses, and says whether it is this person's now. Two people in one store would each
    /// find the other's tiles refused, and its keeper would see that they belong together.
    pub fn claim(&self) -> Result<bool, String> {
        // Asked first: not every store leaves alone what is there.
        if self.keeper.get(OWNER)?.is_none() {
            self.keeper.put(OWNER, &self.sheets.seal(OWNER, &[])?)?;
        }
        let held = self.keeper.get(OWNER)?.ok_or("it did not keep what it was given")?;
        Ok(self.sheets.open(OWNER, &held).is_some())
    }

    fn put_sheet(&self, keys: &Keys) -> Result<String, LogError> {
        let sheet = write_sheet(keys).ok_or(LogError::Damaged)?;
        let name = self.name_of_sheet(&sheet);
        self.sheets.seal(&name, &sheet).and_then(|sealed| self.keeper.put(&name, &sealed)).map_err(LogError::Remote)?;
        lock(&self.left).push(name.clone());
        Ok(name)
    }
    fn name_of_sheet(&self, sheet: &[u8]) -> String {
        format!("{SHEET}{}", self.sheets.name(&hex(&Sha256::digest(sheet))))
    }
    /// The keys of a sheet. The outer `None` is for one that is gone, the inner for one that these devices did not write.
    fn sheet(&self, name: &str) -> Result<Option<Option<Keys>>, LogError> {
        let sealed = self.keeper.get(name).map_err(LogError::Remote)?;
        Ok(sealed.map(|sealed| self.sheets.open(name, &sealed).and_then(|sheet| read_sheet(&sheet))))
    }
    fn all_sheets(&self) -> Result<BTreeSet<String>, LogError> {
        let names = self.keeper.list().map_err(LogError::Remote)?;
        Ok(names.into_iter().filter(|name| is_sheet(name)).collect())
    }
}

fn is_tile(name: &str) -> bool {
    unhex(name).is_some()
}
fn is_sheet(name: &str) -> bool {
    name.strip_prefix(SHEET).is_some_and(is_tile)
}

/// The step that names each key, and the key: 64 bytes for each, in the order of the names.
fn write_sheet(keys: &Keys) -> Option<Zeroizing<Vec<u8>>> {
    let mut out = Zeroizing::new(Vec::with_capacity(keys.len() * 64));
    for (step, key) in keys {
        out.extend_from_slice(&unhex(step)?);
        out.extend_from_slice(key.as_bytes());
    }
    Some(out)
}
fn read_sheet(sheet: &[u8]) -> Option<Keys> {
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
        self.tiles.name(tile)
    }
    fn list(&self) -> Result<Vec<String>, String> {
        Ok(self.keeper.list()?.into_iter().filter(|name| is_tile(name)).collect())
    }
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
        // What these devices did not write is given as no tile, so it is refused alone and the rest still come.
        Ok(self.keeper.get(name)?.map(|sealed| self.tiles.open(name, &sealed).map_or_else(Vec::new, |tile| tile.to_vec())))
    }
    fn since(&self, after: Option<&str>, _: Option<&Interest>) -> Result<Tail, String> {
        let tail = self.keeper.since(after)?;
        *lock(&self.came) = tail.names.iter().filter(|name| is_sheet(name)).cloned().collect();
        Ok(Tail { names: tail.names.into_iter().filter(|name| is_tile(name)).collect(), ..tail })
    }
}

impl Remote for Mailbox<'_> {
    fn put(&self, tile: &str, bytes: &[u8]) -> Result<(), String> {
        let name = self.tiles.name(tile);
        self.keeper.put(&name, &self.tiles.seal(&name, bytes)?)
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
}

impl Reached {
    pub fn to_json(&self) -> Value {
        json!({ "place": self.place.to_json(), "sheets": self.sheets, "known": self.known, "moves": self.moves })
    }
    pub fn from_json(value: &Value) -> Option<Reached> {
        let names = |of: &str| value.get(of)?.as_array()?.iter().map(|x| x.as_str().map(str::to_owned)).collect::<Option<Vec<_>>>();
        let moves = usize::try_from(value.get("moves")?.as_u64()?).ok()?;
        Some(Reached { place: Place::from_json(value.get("place")?)?, sheets: names("sheets")?, known: names("known")?, moves })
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
    /// What to give the next call.
    pub reached: Reached,
}

/// What the sheets of a mailbox gave.
#[derive(Default)]
struct SheetsRead {
    /// Those that are not in the vault yet.
    fitting: Fitting,
    /// How many are.
    keys: usize,
    /// Whether one holds a key that has gone.
    untidy: bool,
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
        out.pulled = self.pull_in_shares(mailbox, Some(&before.place), &mut |now| {
            let sheets = sheets.get_or_insert_with(to_read);
            // Up to the first that names a record which has not come.
            while let Some(name) = sheets.last() {
                if !self.take_sheet(mailbox, name, &mut read)? {
                    break;
                }
                sheets.pop();
            }
            read.keys += self.put_away(&mut read.fitting)?;
            progress(now);
            Ok(())
        })?;
        for name in sheets.unwrap_or_else(to_read) {
            if !self.take_sheet(mailbox, &name, &mut read)? {
                out.reached.sheets.push(name);
            }
        }
        out.keys = read.keys + self.put_away(&mut read.fitting)?;
        out.pulled.refused.append(&mut read.strange);
        let came = std::mem::take(&mut *lock(&mailbox.came));
        if out.pulled.place.of.is_none() {
            out.reached.known.extend(came);
        }
        lock(&mailbox.left).clear();

        let moves = self.moves();
        if read.untidy || moves != before.moves {
            // What this device put there itself is not read again, unless a key in it was never taken.
            out.reached.sheets.append(&mut self.tidy(mailbox)?);
        }
        out.sent = self.leave(mailbox)?;
        let again: HashSet<&String> = out.reached.sheets.iter().collect();
        out.reached.known.extend(std::mem::take(&mut *lock(&mailbox.left)).into_iter().filter(|name| !again.contains(name)));
        out.reached.moves = moves;
        out.reached.place = out.pulled.place.clone();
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
        for name in mailbox.all_sheets()? {
            let Some(Some(mut keys)) = mailbox.sheet(&name)? else { continue };
            let gone = self.gone(&keys.keys().cloned().collect::<Vec<_>>())?.gone;
            if gone.is_empty() {
                continue;
            }
            for step in &gone {
                keys.remove(step);
            }
            // The smaller one first: stopped between the two, no key is lost, and the next call goes on.
            if !keys.is_empty() {
                let smaller = mailbox.put_sheet(&keys)?;
                if !self.holds_all(&keys)? {
                    again.push(smaller);
                }
            }
            mailbox.keeper.remove(&name).map_err(LogError::Remote)?;
        }
        Ok(again)
    }

    /// Leaves the tiles that the mailbox lacks, each after the keys of its records, so that whoever finds the one
    /// finds the other.
    fn leave(&self, mailbox: &Mailbox) -> Result<usize, LogError> {
        let there: HashSet<String> = mailbox.list().map_err(LogError::Remote)?.into_iter().collect();
        let tiles = self.unsent(|id| there.contains(&mailbox.name_of(id)))?;
        let mut rest = &tiles[..];
        while !rest.is_empty() {
            let mut records = 0;
            let fit = rest.iter().take_while(|tile| {
                records += tile.records.len();
                records <= ON_A_SHEET
            });
            let (now, later) = rest.split_at(fit.count().max(1));
            let keys: Vec<_> = self.keys_in(now.iter().map(|tile| &**tile))?.into_iter().collect();
            for some in keys.chunks(ON_A_SHEET) {
                mailbox.put_sheet(&some.iter().cloned().collect())?;
            }
            for tile in now {
                mailbox.put(&tile.id, &tile.bytes).map_err(LogError::Remote)?;
            }
            self.sent(now.iter().map(|tile: &std::sync::Arc<Tile>| mailbox.name_of(&tile.id)))?;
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
