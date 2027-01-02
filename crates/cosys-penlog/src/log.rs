//! The log: one way in, one way out. What comes in is judged, sealed and written, with its
//! key in the vault first. What goes out was opened in memory. The rules of custody are `SealedLog`'s in
//! `@cosys/penlog`, so both languages destroy the same keys on the same records.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::archetype::Archetype;
use crate::diff::{base_of, is_diff, make_whole, whole_of, WHOLE_OF, WHOLE_VERSION};
use crate::engine::{lock, Engine, EngineError};
use crate::record::{Record, Relation};
use crate::index::{About, Arrival, Index, Layers, MemoryIndex};
use crate::interest::{covers, lack, Interest, Lack};
use crate::receipts::Erasure;
use crate::remote::{Remote, Source, Tail, Takes};
use crate::sealed::{open_stored, read_stored, seal_all, Draft, Error, Key, Opened};
use crate::signed::{check_all, hex, is_open, move_keys, on_all_cores, sign_commitment, KeyMove, Kind, Refusal, Signer, KEY_MOVE, SIGNATURE};
use crate::stolen::{Settled, StolenKeys, STOLEN_KEY};
use crate::store::{Among, Part, Store, Wrote, MOST_BYTES};
use crate::tile::{Tile, TileError};
use crate::vault::{Keys, Vault, VaultError};

/// The role of a ref to the record that this one was made from. A move or a redaction of that one reaches it.
pub const MADE_FROM: &str = "made-from";
pub(crate) const SUPERSEDES: &str = "supersedes";
pub(crate) const RETRACTS: &str = "retracts";
/// How many tiles that came from elsewhere share a write, at most.
const TAKEN_AT_ONCE: usize = 256;

/// The most bytes in a share, and how long it may take to come, once it has the `MOST_BYTES` that each may have. Each share is
/// a write to the log and one to the vault, which cost less when they are larger, and shows what came when it is done.
const MOST_IN_A_SHARE: usize = 4 << 20;
const SOON: Duration = Duration::from_millis(100);
/// How many tiles are gone through at once, at most.
const READ_AT_ONCE: usize = 8;
/// How many writes an index takes in at once, at most.
const INDEXED_AT_ONCE: u64 = 500;
/// How many records the index has in memory alone, at most, before a save sends them to the kept one.
const EPOCH: usize = 16_384;
/// With this many a save waits, since the disk does not keep up.
const MOST_WAITING: usize = 4 * EPOCH;
/// How many keys are made ahead of their records, at most.
const SPARES: usize = 64;
/// Of so many keys at most each is looked for under both of its names.
const ASKED_BOTH_WAYS: usize = 200;
/// Where the index keeps the records whose content the door does not accept. No read asks it for the empty entity.
const UNREAD: &str = "";

const BY_A_THIEF: &str = "its key was stolen, and a report refuses it";

/// What the door says of a record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    Yes,
    /// Not on what is held now, such as before the grant that allows it has come. Its tile waits and is asked
    /// for again.
    NotYet,
    /// Never, and why.
    No(String),
}

/// What an app decides. Every device has to answer alike on the same records, or they come to hold different
/// logs. Its answers are asked for while the log is locked, so it must not call the log.
pub trait Door: Send + Sync {
    /// Whether this author may write this record, judged by what is readable without its key. Asked of every
    /// record, written here or sent.
    fn may_write(&self, record: &Record) -> Verdict;
    /// Reads what a record of this concept holds, and gives back only what it has read. [`crate::Kinds`] does this for types that
    /// serde reads. The error is why it is not accepted, as of a concept that is not known. Asked before a
    /// record is sealed here, and of one that was sent when its key opens it. What it does not read is never
    /// written, and never given to a reader.
    ///
    /// It must read what it gave back as the same again. What a concept holds stays as it is under that name, version
    /// and all, so that every device says the same: for another shape, begin `reading@2`.
    fn content(&self, concept: &str, content: Opened) -> Result<Opened, String>;
    /// Whether new records of this concept are written open: signed, with their entity and body for anyone to read who has the
    /// tile. **Such a record can never be redacted**, since it has no key to destroy. Say nothing, and records are
    /// encrypted. It says nothing of those that are held or arrive: each is read by what it is.
    fn is_plain(&self, _concept: &str) -> bool {
        false
    }
    /// How the records of one entity in this concept merge, for [`Log::value`]. What it says stays as it is under that name and version.
    fn archetype(&self, _concept: &str) -> Option<&Archetype> {
        None
    }
    /// Whether a record of this concept may hold only what changed since the version it replaces ([`crate::diff_of`]). Every read then
    /// gives it whole, and asks `content` to read that as well. One whose older version is closed or has not come is closed in the same way.
    fn takes_diffs(&self, _concept: &str) -> bool {
        false
    }
    /// Who may report a stolen key, and what was reported. A record by a key that was reported then waits until a report says that
    /// it counts, and one that a report refuses is closed. A move of a key that is refused no longer counts, so what a thief
    /// redacted opens again once its key is given back, from a backup say ([`Log::accept`]).
    fn stolen(&self) -> Option<&StolenKeys> {
        None
    }
    /// Whether a key acts for an owner: a group, or a person's other key. Once yes, it must stay yes.
    fn acts_for(&self, who: &str, owner: &str) -> bool {
        who == owner
    }
}

/// Why the log did not do what it was asked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LogError {
    Engine(EngineError),
    Vault(VaultError),
    /// The record could not be made or opened.
    Record(Error),
    /// The records do not make a tile.
    Tile(TileError),
    /// What the log's store holds does not fit together.
    Damaged,
    /// This id is held already, with something else under it.
    Conflict(String),
    /// The door refused it: the record's id, or its concept when it has none yet, and why.
    Refused(String, String),
    /// The door does not allow it yet.
    NotYet(String),
    /// Nobody signs for this log, so it cannot be written to.
    NoSigner,
    /// It is not a sealed record held here.
    NotHeld(String),
    /// The signer does not own its key.
    NotOwner(String),
    /// It was redacted, so its key has no owner.
    Redacted(String),
    /// It was written open. It has no key, so it can neither be redacted nor moved.
    WrittenOpen(String),
    /// Its key is not held here. Moved on without it, the key would be lost to everyone.
    KeyNotHere(String),
    /// This is not a point in the log's past.
    NoSuchPoint(String),
    /// The remote failed.
    Remote(String),
    /// The projection failed.
    Projection(String),
    /// The index of entities failed. It can be deleted, and is then made again.
    Index(String),
    /// The projection has applied more than this log holds, so it is another log's, and has to be made anew.
    Ahead,
}

impl std::fmt::Display for LogError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            LogError::Engine(why) => why.fmt(f),
            LogError::Vault(why) => why.fmt(f),
            LogError::Record(why) => why.fmt(f),
            LogError::Tile(why) => why.fmt(f),
            LogError::Damaged => f.write_str("the log's store does not fit together"),
            LogError::Conflict(id) => write!(f, "id {id} already holds a different record"),
            LogError::Refused(what, why) => write!(f, "{what} is refused at the door: {why}"),
            LogError::NotYet(what) => write!(f, "{what} is not allowed yet"),
            LogError::NoSigner => f.write_str("nobody signs for this log, so it cannot be written to"),
            LogError::NotHeld(id) => write!(f, "{id} is not a sealed record held here"),
            LogError::NotOwner(id) => write!(f, "the signer does not own the key of {id}"),
            LogError::Redacted(id) => write!(f, "{id} was redacted, so its key has no owner"),
            LogError::WrittenOpen(id) => write!(f, "{id} was written open, so it can be neither redacted nor moved: it has no key"),
            LogError::KeyNotHere(id) => write!(f, "the key of {id} is not held here, so it cannot be handed on"),
            LogError::NoSuchPoint(point) => write!(f, "{point} is not a point in this log"),
            LogError::Remote(why) => write!(f, "the remote: {why}"),
            LogError::Projection(why) => write!(f, "the projection: {why}"),
            LogError::Index(why) => write!(f, "the index: {why}"),
            LogError::Ahead => f.write_str("the projection was made from another log"),
        }
    }
}

impl std::error::Error for LogError {}

impl From<EngineError> for LogError {
    fn from(e: EngineError) -> Self {
        LogError::Engine(e)
    }
}
impl From<VaultError> for LogError {
    fn from(e: VaultError) -> Self {
        LogError::Vault(e)
    }
}
impl From<Error> for LogError {
    fn from(e: Error) -> Self {
        LogError::Record(e)
    }
}

/// What can be seen of a record's content here.
#[derive(Debug, Clone, PartialEq)]
pub enum Content {
    /// It is open, and stands in the record.
    Open,
    /// No key has come for it, or the one held is another record's.
    Sealed,
    /// Nobody can read it again. These moves did it.
    Redacted(Vec<String>),
    /// Its key moved to another owner in these moves, and has not been handed to this device since.
    Moved(Vec<String>),
    /// It opened, and is not what a record of its concept holds.
    Invalid(String),
}

/// A record as it can be read here. Unless its content is open, its entity is empty and its body null.
#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    pub record: Record,
    pub content: Content,
}

/// Which records to read. What is `None` narrows nothing.
#[derive(Debug, Clone, Default)]
pub struct Scan {
    pub ids: Option<Vec<String>>,
    pub concepts: Option<Vec<String>>,
    /// A record that is not open has no entity to match.
    pub entities: Option<Vec<String>>,
    /// Records that point at one of these.
    pub targets: Option<Vec<String>>,
}

/// The latest rows of an entity, as held: a record that comes later can still replace one.
#[derive(Debug, Clone, PartialEq)]
pub struct Heads {
    pub rows: Vec<Row>,
    /// Those that a record which cannot be read here says it replaces.
    pub doubted: Vec<String>,
}

/// What the records of an entity come to, as held: a record that comes later can still change it.
#[derive(Debug, Clone, PartialEq)]
pub struct Folded {
    /// `None` when nothing can be read here. What was redacted or moved is not in it.
    pub value: Option<Value>,
    /// Of a concept with versions: the other latest rows, which were written apart, the newest first.
    pub others: Vec<Row>,
}

/// Hears of each share of a pull.
pub(crate) type Told<'t> = &'t mut dyn FnMut(Progress) -> Result<(), LogError>;

/// How far a pull is, of the tiles it is after.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Progress {
    pub done: usize,
    pub of: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Pulled {
    /// Records that were not held before.
    pub taken: usize,
    /// Tiles that were turned away whole, and why. The next pull asks for them again: a later version of the app, or a door
    /// that has learned more, may take them.
    pub refused: Vec<(String, String)>,
    /// Tiles that hold a record the door does not allow yet. The next pull asks for them again.
    pub waiting: Vec<String>,
    /// What this log takes and the source does not, so that finding none of it there says nothing. `None` when
    /// the source does not say what it takes.
    pub lacks: Option<Lack>,
    /// What to give the next pull from the same source, so that it asks only for what came since.
    pub place: Place,
}

/// How far a log has read a source. It may be kept anywhere: one that no longer fits the source or this log,
/// after either was restored from a backup, costs a full list and misses nothing.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Place {
    /// The source's point, or `None` to be given everything.
    pub of: Option<String>,
    /// This log's own point when it had read that far.
    pub here: Option<String>,
    /// Names to ask for again: they could not be read yet, were not allowed yet, or were refused.
    pub again: Vec<String>,
    /// What this log took by then, or `None` for everything. The place is good for this and for any interest it
    /// contains.
    pub interest: Option<Interest>,
}

impl Place {
    /// The same JSON as `@cosys/penlog`'s.
    pub fn to_json(&self) -> Value {
        json!({ "of": self.of, "here": self.here, "again": self.again, "interest": self.interest.as_ref().map(Interest::to_json) })
    }
    pub fn from_json(value: &Value) -> Option<Place> {
        let point = |name: &str| match value.get(name)? {
            Value::Null => Some(None),
            other => other.as_str().map(|x| Some(x.to_owned())),
        };
        let again = value.get("again")?.as_array()?.iter().map(|x| x.as_str().map(str::to_owned));
        let interest = match value.get("interest")? {
            Value::Null => None,
            some => Some(Interest::from_json(some)?),
        };
        Some(Place { of: point("of")?, here: point("here")?, again: again.collect::<Option<_>>()?, interest })
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Moved {
    /// The records whose key was moved now, with those made from them.
    pub moved: Vec<String>,
    /// Records made from them that this signer could not move, so their content is still there.
    pub left: Vec<String>,
    /// New records, each with what a version read as that holds only what changed since one of them, so that it can still be read. Hand
    /// their keys to whoever reads that version.
    pub kept: Vec<String>,
}

/// What a check of the whole log found (`Log::verify`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Verified {
    /// The point the log had reached. What came later was not looked at.
    pub point: Option<String>,
    /// How many were checked. One that lies in two tiles counts twice.
    pub records: usize,
    /// Those that are not what their author signed, and why.
    pub refused: Vec<(String, Refusal)>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Accepted {
    pub taken: usize,
    /// Keys left out: their record or move is not held here yet, the key has moved on or was destroyed
    /// since, or it is not the one the record was sealed under.
    pub refused: Vec<String>,
}

/// Names of keys that open nothing here.
#[derive(Debug, Default)]
pub(crate) struct Gone {
    /// Redacted, or moved on to another name.
    pub(crate) gone: Vec<String>,
    /// Something they rest on is not held yet.
    pub(crate) unknown: Vec<String>,
}

/// What a projection is told of one record.
#[derive(Debug, Clone, PartialEq)]
pub enum Change {
    /// Show this record, in place of what is shown of it now.
    Show(Record),
    /// Show nothing of the record with this id, and keep nothing of its content.
    Hide(String),
}

/// A store that is made from the log, such as the SQLite that screens read.
pub trait Projection {
    /// The number of the last write applied, or 0. It is kept in the projection's own store.
    fn at(&self) -> Result<u64, String>;
    /// Applies these changes and keeps the number, all in one transaction. Applying one again changes nothing.
    fn apply(&mut self, number: u64, changes: &[Change]) -> Result<(), String>;
}

/// One place in a key's history: who owns it since `step`, which `by` signed and which follows `under`.
struct Step {
    step: String,
    owner: String,
    by: String,
    under: Option<String>,
}

struct Custody {
    /// The other name that the record's own key may be held under.
    made: String,
    /// A move that is held does not count, since nobody has said that its author acts for the owner. The door may
    /// still learn it.
    undecided: bool,
    steps: Vec<Step>,
    /// The steps that nothing follows. Two moves made apart leave two.
    tips: Vec<usize>,
    redactions: Vec<String>,
}

/// The steps that its key is held under now.
fn steps_of(c: &Custody) -> Vec<String> {
    let mut tips: Vec<String> = c.tips.iter().map(|&at| c.steps[at].step.clone()).collect();
    tips.sort();
    tips
}

/// What the held moves and signatures say. Worked out from the log, never stored: from all of it when it is opened,
/// and then from what each write brought. Both ways end alike, whatever the order and however it was split.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct State {
    /// Commitments that their authors signed: author, then id.
    signed: HashSet<(String, String)>,
    redacted: HashMap<String, Vec<String>>,
    /// Records whose key has moved, with the steps that its owners hold it under now.
    moved: HashMap<String, Vec<String>>,
    /// How many moves of each record's key count, to nobody too, and of all together.
    counted: HashMap<String, usize>,
    moves: usize,
    /// Every record that a held move names, itself held or not. Only these can have an owner beside their author.
    named: HashSet<String>,
    /// Those with a move that the door may still come to count, which are looked at each time.
    undecided: BTreeSet<String>,
    /// The records held here that a report refuses, moves too. It is not noted: reports are few.
    refused: BTreeSet<String>,
    /// Lists of records that a write said keys were on their way for, and no later write that they came, each with the number of
    /// openings that saw it. Whoever wrote it is putting them away now, or was stopped.
    coming: Vec<(Vec<String>, u32)>,
    /// Those of this program, which it names again once it has looked what was written meanwhile.
    putting: Vec<Vec<String>>,
    /// The writes that named keys once more for a program that was stopped.
    again: BTreeSet<u64>,
    /// The number of the last write that this was worked out from.
    at: u64,
}

/// A log that is opened this many writes after its last note goes through everything again, which then takes no longer.
const MOST_SINCE_A_NOTE: u64 = 500;
/// A note is made after this many writes, since a program may end without closing its log.
const NOTED_EACH: u64 = 250;
/// What `State` was at some point, in the vault.
const STATE: &str = "state";
/// Two points: that of the state noted, and one up to which nothing changed it.
const UP_TO: &str = "up to";

/// What the vault has a note of.
#[derive(Default)]
struct Noted {
    /// The point of the noted state.
    state: Option<String>,
    /// The write that the notes reach.
    at: u64,
    /// Whether anything was learned since then that is not in it.
    learned: bool,
}

impl State {
    /// As bytes, all but `at`.
    fn note(&self, point: &str) -> Vec<u8> {
        let mut signed: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
        self.signed.iter().for_each(|(author, id)| signed.entry(author).or_default().push(id));
        let note = (2, point, signed, &self.redacted, &self.moved, &self.counted, &self.named, &self.undecided, &self.coming);
        serde_json::to_vec(&note).expect("texts and numbers")
    }

    /// The point, and the state at it. `None` when another version of this wrote it.
    fn of_note(note: &[u8]) -> Option<(String, State)> {
        type Note = (u64, String, BTreeMap<String, Vec<String>>, HashMap<String, Vec<String>>, HashMap<String, Vec<String>>, HashMap<String, usize>, HashSet<String>, BTreeSet<String>, Vec<(Vec<String>, u32)>);
        let (version, point, signed, redacted, moved, counted, named, undecided, coming): Note = serde_json::from_slice(note).ok()?;
        let signed = signed.into_iter().flat_map(|(author, ids)| ids.into_iter().map(move |id| (author.clone(), id))).collect();
        let moves = counted.values().sum();
        (version == 2).then_some((point, State { signed, redacted, moved, counted, moves, named, undecided, coming, ..State::default() }))
    }

    /// Takes in a write that says that keys are coming for these records, or that they came.
    fn expect(&mut self, records: Vec<String>) {
        match self.coming.iter().position(|(ids, _)| *ids == records) {
            Some(same) => drop(self.coming.remove(same)),
            None => self.coming.push((records, 0)),
        }
    }

    /// Puts what was found of one record in place of what was known of it.
    fn learn(&mut self, id: &str, c: &Custody) {
        let counted = c.steps.len() - 1 + c.redactions.len();
        if counted == 0 {
            // A move counted until a report refused it.
            self.moves -= self.counted.remove(id).unwrap_or(0);
            self.redacted.remove(id);
            self.moved.remove(id);
            return;
        }
        self.moves = self.moves + counted - self.counted.insert(id.to_owned(), counted).unwrap_or(0);
        if !c.redactions.is_empty() {
            self.moved.remove(id);
            self.redacted.insert(id.to_owned(), c.redactions.clone());
        } else {
            self.redacted.remove(id);
            self.moved.insert(id.to_owned(), steps_of(c));
        }
    }

    /// The names a record's key may be held under now.
    fn places(&self, id: &str) -> Vec<String> {
        if self.redacted.contains_key(id) {
            return Vec::new();
        }
        self.moved.get(id).cloned().unwrap_or_else(|| vec![id.to_owned()])
    }
}

/// The vault's name for a key that was made before its record. It names the author too: whoever has read a record can seal
/// another under the same key, and redacting that one must not reach this one's key.
fn made_for(author: &str, hash: [u8; 32]) -> String {
    format!("key {author} {}", hex(&hash))
}

/// That name for the key of a sealed record.
fn made_name(r: &Record) -> Option<String> {
    crate::sealed::key_hash(r).map(|hash| made_for(&r.author, hash))
}

/// Keys that the vault holds already, for records to come. They are not known again once the log is closed, and open nothing.
#[derive(Default)]
struct Spares {
    keys: Vec<Key>,
    /// How many were used since the log was opened. No more than that are made ahead.
    used: usize,
}

/// The vault's name for a key that waits to be handed to the owner this step names.
fn waiting(step: &str) -> String {
    format!("to {step}")
}

/// A name that arrived, and how many records its tile brought or why it brought none.
type Judged = (String, Result<usize, LogError>);

/// Everything a log stands on.
pub struct Parts {
    pub engine: Box<dyn Engine>,
    pub vault: Box<dyn Vault>,
    pub door: Box<dyn Door>,
    /// Who writes here. Without one the log can be read, and can pull.
    pub signer: Option<Box<dyn Signer + Send + Sync>>,
    /// What to take from others, or `None` for everything. A tile comes whole, with whatever else is in it, and
    /// what is appended here is kept either way. It may be widened when the log is next opened, and the next
    /// pull then lists each source whole once.
    pub interest: Option<Interest>,
}

pub struct Log {
    interest: Option<Interest>,
    store: Store,
    vault: Box<dyn Vault>,
    door: Box<dyn Door>,
    signer: Option<Box<dyn Signer + Send + Sync>>,
    /// Held through every call, so that what a call reads still stands when it writes.
    pub(crate) state: Mutex<State>,
    index: Mutex<Indexed>,
    spares: Mutex<Spares>,
    /// What the records of each entity came to when it was last asked for, by concept and entity. It is in memory only, and goes when what can be
    /// read changes.
    values: Mutex<HashMap<(String, String), Running>>,
    /// How often that happened.
    forgotten: AtomicU64,
    /// Used only while `state` is held.
    noted: Mutex<Noted>,
}

/// What the records of an entity came to, up to a write.
struct Running {
    value: Value,
    /// The stamp and the id of the last of them in order.
    last: (i64, String),
    at: u64,
}
/// How many entities are kept so, and how many writes are looked through for what came since. With more, every record is read again.
const MOST_VALUES: usize = 10_000;
const MOST_SINCE: u64 = 256;

/// What `Log::latest_since` gives.
#[derive(Debug, Clone, PartialEq)]
pub struct Latest {
    /// The number to ask with next.
    pub up_to: u64,
    /// By entity.
    pub entities: BTreeMap<String, Heads>,
    /// Records that came or changed and cannot be read here. Whoever shows one of them asks again for the entity it was about.
    pub closed: Vec<String>,
}

/// The records that this one says it replaces.
fn replaced_by(r: &Record) -> Vec<String> {
    r.refs.iter().filter(|x| x.role == SUPERSEDES).map(|x| x.target.clone()).collect()
}

fn targets<'r>(r: &'r Record, role: &'r str) -> impl Iterator<Item = &'r str> {
    r.refs.iter().filter(move |x| x.role == role).map(|x| x.target.as_str())
}

/// Whether a request asks for this record to be ended. One that asks for everything and for a record too asks for nothing.
fn asks_for(request: &Record, old: &Record) -> bool {
    let asked: BTreeSet<&str> = targets(request, "asks").collect();
    let all = asked.contains("*") && asked.len() == 1 && old.stamp <= request.stamp;
    (all || (asked.contains(old.id.as_str()) && !asked.contains("*"))) && targets(request, RETRACTS).next().is_none()
}

/// The index, and the number of the last write that it has taken in, once we have looked.
struct Indexed {
    index: Layers,
    at: Option<u64>,
}

/// What the index has in memory is kept, so that the next read after opening does not wait. When this fails or is never
/// reached, the log tells the index again.
impl Drop for Log {
    fn drop(&mut self) {
        drop(self.now());
        let _ = self.keep(&mut lock(&self.index));
        self.note(&lock(&self.state), 1);
    }
}

impl Log {
    /// Opens the log, and finishes any redaction that was cut short.
    pub fn open(parts: Parts) -> Result<Log, LogError> {
        Log::open_with(parts, Box::new(MemoryIndex::default()))
    }

    /// Opens the log in this folder, and makes both when they are not there. Everything is in SQLCipher files: the log in
    /// `pen.db`, and the key of each record in `vault.db`, with the index. The vault has to be left out of
    /// backups that keep old versions. The key belongs in the system's
    /// keystore: without it nothing in the folder can be read again.
    #[cfg(feature = "sqlcipher")]
    pub fn in_folder(
        folder: &std::path::Path,
        key: &Key,
        door: Box<dyn Door>,
        signer: Option<Box<dyn Signer + Send + Sync>>,
    ) -> Result<Log, LogError> {
        let made = std::fs::create_dir_all(folder);
        made.map_err(|e| LogError::Engine(EngineError::Failed(format!("{}: {e}", folder.display()))))?;
        let key_for = |use_of: &str| Key::from_bytes(crate::disk::hmac(key.as_bytes(), format!("penlog-folder/1 {use_of}").as_bytes()));
        let engine = crate::sql::SqlEngine::open(&folder.join("pen.db"), &key_for("log"))?;
        let vault = crate::sql::SqlVault::open(&folder.join("vault.db"), &key_for("vault"))?;
        let index = vault.index()?;
        let parts = Parts {
            engine: Box::new(engine),
            vault: Box::new(vault),
            door,
            signer,
            interest: None,
        };
        Log::open_with(parts, Box::new(index))
    }

    /// Opens the log with an index of entities that is kept, such as `SqlIndex`. `open` makes one in memory, by opening
    /// every record once at the first read of an entity.
    pub fn open_with(parts: Parts, index: Box<dyn Index>) -> Result<Log, LogError> {
        let Parts { engine, vault, door, signer, interest } = parts;
        let interest = interest.map(Interest::with_own);
        let log = Log { interest, store: Store::new(engine), vault, door, signer, state: Mutex::default(), index: Mutex::new(Indexed { index: Layers::over(index), at: None }), spares: Mutex::default(), values: Mutex::default(), forgotten: AtomicU64::new(0), noted: Mutex::default() };
        let mut state = lock(&log.state);
        log.go_on(&mut state)?;
        let coming = !state.coming.is_empty();
        if coming {
            log.finish_coming(&mut state)?;
        }
        log.up_to_now(&mut state)?;
        if coming {
            log.note(&state, 1);
        }
        drop(state);
        Ok(log)
    }

    /// The state, once it has what another program wrote to the same store since. So what that closed is closed here too, and what it
    /// opened open. When nobody else wrote it costs one look for the number after the last.
    pub(crate) fn now(&self) -> Result<MutexGuard<'_, State>, LogError> {
        let mut state = lock(&self.state);
        if self.store.last()? > state.at {
            self.up_to_now(&mut state)?;
        }
        Ok(state)
    }

    /// `catch_up` until nobody else wrote meanwhile, which what was put in the vault until then has to wait for.
    fn up_to_now(&self, state: &mut State) -> Result<(), LogError> {
        loop {
            self.catch_up(state)?;
            if self.store.last()? > state.at {
                continue;
            }
            let Some(ids) = state.putting.first() else { return Ok(()) };
            self.store.note_keys(ids)?;
            state.putting.remove(0);
        }
    }

    /// Puts keys in the vault for these records, and says so in the log before. Another program may redact one of them in between, so
    /// `up_to_now` has to follow: it destroys that key again, and then says that the others came. Cut short, the next opening does it.
    fn keep_for(&self, state: &mut State, records: BTreeSet<String>, keys: &Keys) -> Result<(), LogError> {
        self.forget_values();
        let ids: Vec<String> = records.into_iter().collect();
        self.store.note_keys(&ids)?;
        state.putting.push(ids);
        Ok(self.vault.put(keys)?)
    }

    /// Does what programs left that were stopped while they put keys away: destroys again those of records that were closed meanwhile,
    /// and says twice that the others came, since a program may still be at it. After two openings it is not looked at again.
    fn finish_coming(&self, state: &mut State) -> Result<(), LogError> {
        let all: BTreeSet<String> = state.coming.iter().flat_map(|(ids, _)| ids).cloned().collect();
        let found = self.custody_of(state, all.clone())?;
        self.learn(state, &found)?;
        self.follow_keys(state, found)?;
        let all: Vec<String> = all.into_iter().collect();
        for _ in 0..2 {
            state.again.insert(self.store.note_keys(&all)?);
        }
        state.coming.retain_mut(|(_, openings)| {
            *openings += 1;
            *openings < 2
        });
        lock(&self.noted).learned = true;
        Ok(())
    }

    // Writing.

    /// Judges, reads, seals, signs and adds records, all or none, and gives their ids. One of a kind that is written open is
    /// signed and not sealed. The same draft given twice is two records, since each has a key of its own, and one record
    /// when it is not sealed. A ref stays readable, so its target is an id and
    /// never a name.
    pub fn append(&self, drafts: &[Draft]) -> Result<Vec<String>, LogError> {
        let mut state = lock(&self.state);
        let signer = self.signer()?;
        let mut read_drafts = Vec::with_capacity(drafts.len());
        for draft in drafts {
            let refused = |why| LogError::Refused(draft.concept.clone(), why);
            if draft.concept == WHOLE_VERSION {
                return Err(refused("it is written by the log alone".into()));
            }
            let given = Opened { entity: draft.entity.clone(), body: draft.body.clone() };
            let read = self.door.content(&draft.concept, given).map_err(refused)?;
            // As every other device will read it.
            if self.door.content(&draft.concept, read.clone()).as_ref() != Ok(&read) {
                return Err(refused("what was read of it does not read the same again".into()));
            }
            read_drafts.push(Draft { entity: read.entity, body: read.body, ..draft.clone() });
        }
        // A key without its record opens nothing. A record without its key could never be read. So the keys are in the
        // vault first, most often since an earlier save.
        let plain: Vec<bool> = read_drafts.iter().map(|draft| self.door.is_plain(&draft.concept)).collect();
        let sealed = plain.iter().filter(|plain| !**plain).count();
        let mut keys = self.new_keys(sealed, &hex(&signer.author()))?.into_iter();
        let mut ready: Vec<(Draft, Option<Key>)> =
            read_drafts.into_iter().zip(&plain).map(|(draft, &plain)| (draft, if plain { None } else { keys.next() })).collect();
        let mut records = seal_all(&ready, signer)?;
        let ids: Vec<String> = records.iter().map(|r| r.id.clone()).collect();
        if sealed < ids.len() {
            // One that is written open twice, word for word, is one record.
            let mut seen = HashSet::new();
            let first: Vec<bool> = ids.iter().map(|id| seen.insert(id)).collect();
            let (mut a, mut b) = (first.iter(), first.iter());
            records.retain(|_| *a.next().expect("one for each"));
            ready.retain(|_| *b.next().expect("one for each"));
        }
        records.iter().try_for_each(|record| self.admit(record))?;
        // No move can name a record that was not there, so nobody has to look at it. A report of a stolen key does say
        // something of others, so the next call takes it in.
        let n = self.store.append(&records)?;
        let reports = records.iter().any(|r| r.concept == STOLEN_KEY);
        if !reports && n.as_ref().is_some_and(|wrote| wrote.n == state.at + 1) {
            state.at += 1;
            self.note(&state, NOTED_EACH);
        }
        let about = |(r, (draft, _)): (&Record, &(Draft, Option<Key>))| About { id: r.id.clone(), concept: r.concept.clone(), entities: vec![draft.entity.clone()], supersedes: replaced_by(r), came: 0 };
        self.wrote(&state, n, || records.iter().zip(&ready).map(about).collect());
        Ok(ids)
    }

    /// A version written whole by itself is held to what its kind holds when that is read.
    fn content(&self, concept: &str, content: Opened) -> Result<Opened, String> {
        if concept == WHOLE_VERSION {
            return Ok(content);
        }
        self.door.content(concept, content)
    }

    /// Keys that the vault holds. When the ones made ahead run out it is given more, in the one write that this save
    /// waits for then.
    fn new_keys(&self, count: usize, author: &str) -> Result<Vec<Key>, LogError> {
        let mut spares = lock(&self.spares);
        if spares.keys.len() < count {
            let more = count - spares.keys.len() + spares.used.min(SPARES);
            let made = (0..more).map(|_| Key::random()).collect::<Result<Vec<_>, _>>()?;
            self.vault.put(&made.iter().map(|key| (made_for(author, key.hash()), key.clone())).collect())?;
            spares.keys.extend(made);
        }
        spares.used += count;
        let left = spares.keys.len() - count;
        Ok(spares.keys.split_off(left))
    }

    /// The keys held under these names, each given by the step it belongs to. `records` are those whose own key may be
    /// among them.
    fn held_keys<'r>(&self, steps: &[String], records: impl Iterator<Item = &'r Record>) -> Result<Keys, LogError> {
        let asked: HashSet<&str> = steps.iter().map(String::as_str).collect();
        let own: HashMap<&str, &Record> = records.filter(|r| asked.contains(r.id.as_str())).map(|r| (r.id.as_str(), r)).collect();
        let made = |steps: &[String]| -> HashMap<String, String> {
            steps.iter().filter_map(|step| Some((made_name(own.get(step.as_str())?)?, step.clone()))).collect()
        };
        // Under the names they were made with, given by their steps.
        let get_made = |names: HashMap<String, String>| -> Result<Keys, LogError> {
            let held = self.vault.get(&names.keys().cloned().collect::<Vec<_>>())?;
            Ok(held.into_iter().filter_map(|(name, key)| Some((names.get(&name)?.clone(), key))).collect())
        };
        // A record written here has its key under the name it was made with, and one that came has it under its own. Of many,
        // most are alike, so the first few tell which name to ask for before the other.
        let (first, rest) = steps.split_at(steps.len().min(ASKED_BOTH_WAYS));
        let names = made(first);
        let held = self.vault.get(&first.iter().chain(names.keys()).cloned().collect::<Vec<_>>())?;
        let came = held.keys().filter(|name| !names.contains_key(*name)).count();
        let mut out: Keys = held.into_iter().map(|(name, key)| (names.get(&name).cloned().unwrap_or(name), key)).collect();
        if rest.is_empty() {
            return Ok(out);
        }
        let left = |out: &Keys| -> Vec<String> { rest.iter().filter(|step| !out.contains_key(*step)).cloned().collect() };
        if 2 * came >= out.len() {
            out.extend(self.vault.get(rest)?);
            out.extend(get_made(made(&left(&out)))?);
        } else {
            out.extend(get_made(made(rest))?);
            out.extend(self.vault.get(&left(&out))?);
        }
        Ok(out)
    }

    /// Adds commitments or attestations, which are stored open, each with its author's signature.
    pub fn commit(&self, drafts: &[Draft]) -> Result<Vec<String>, LogError> {
        let mut state = lock(&self.state);
        let signer = self.signer()?;
        let mut records = Vec::new();
        for draft in drafts {
            let (open, signature) = sign_commitment(draft, signer)?;
            self.admit(&open)?;
            self.admit(&signature)?;
            records.extend([open, signature]);
        }
        let n = self.store.append(&records)?;
        let open: Vec<&Record> = records.iter().filter(|r| is_open(&r.concept)).collect();
        state.signed.extend(open.iter().map(|r| (r.author.clone(), r.id.clone())));
        let about = |r: &&Record| About { id: r.id.clone(), concept: r.concept.clone(), entities: vec![r.entity.clone()], supersedes: replaced_by(r), came: 0 };
        self.wrote(&state, n, || open.iter().map(about).collect());
        Ok(open.into_iter().map(|r| r.id.clone()).collect())
    }

    fn signer(&self) -> Result<&(dyn Signer + Send + Sync), LogError> {
        self.signer.as_deref().ok_or(LogError::NoSigner)
    }

    /// The door's answer, and before it the one rule of every log: a record ends one other, and answers a request for it, which
    /// is a record too. Its refs say so, and they are never sealed. To withdraw a grant is not to delete.
    fn may_write(&self, record: &Record) -> Verdict {
        let count = |role: &str| record.refs.iter().filter(|r| r.role == role).count();
        if record.concept != "grant@1" && count("retracts") > 0 && (count("retracts"), count("answers")) != (1, 1) {
            return Verdict::No("it has to end one record and name one request that it answers".into());
        }
        match self.door.stolen() {
            Some(stolen) => stolen.may_write(record, |r| self.door.may_write(r)),
            None => self.door.may_write(record),
        }
    }

    fn admit(&self, record: &Record) -> Result<(), LogError> {
        match self.may_write(record) {
            Verdict::Yes => Ok(()),
            Verdict::NotYet => Err(LogError::NotYet(record.concept.clone())),
            Verdict::No(why) => Err(LogError::Refused(record.concept.clone(), why)),
        }
    }

    /// Moves the keys of these records to another owner, or with `None` to nobody, which redacts them. An
    /// owner is a public key, or the name of a group that the door knows. From here on a record is closed to
    /// whoever is not its new owner, on every device that has the move. `handover` gives the keys to send to
    /// the new owner, and `handed` destroys them here once they have arrived.
    ///
    /// What was made from these records goes with them, where this signer owns it. What was written open has no key: it stays
    /// readable and is named in `left`, and to ask for one by its id is an error.
    pub fn move_to(&self, ids: &[String], stamp: i64, to: Option<&str>) -> Result<Moved, LogError> {
        let mut state = lock(&self.state);
        let signer = self.signer()?;
        let me = hex(&signer.author());
        let asked: BTreeSet<String> = ids.iter().cloned().collect();
        let made = self.made_from(&asked)?;
        // Brought up to now, the state knows every record whose key ever moved, and only those are looked up.
        self.up_to_now(&mut state)?;
        let all: BTreeSet<String> = asked.union(&made).cloned().collect();
        let moves = self.moves_of(all.iter().filter(|id| state.named.contains(*id)))?;
        let custody = self.custody(&state, moves, &all)?;
        let keyless = self.store.held(all.iter().filter(|id| !custody.contains_key(*id)).map(String::as_str))?;
        let mut out = Moved::default();
        let mut steps = Vec::new();
        for id in asked.iter().chain(&made) {
            let made = made.contains(id);
            let Some(now) = custody.get(id) else {
                let open = keyless.get(id).is_some_and(|r| read_stored(r).is_some());
                match (made, open) {
                    (true, true) => out.left.push(id.clone()),
                    (true, false) => {}
                    (false, true) => return Err(LogError::WrittenOpen(id.clone())),
                    (false, false) => return Err(LogError::NotHeld(id.clone())),
                }
                continue;
            };
            if !now.redactions.is_empty() {
                if to.is_none() || made {
                    continue;
                }
                return Err(LogError::Redacted(id.clone()));
            }
            let tips = || now.tips.iter().map(|&at| &now.steps[at]);
            if made && tips().all(|t| Some(t.owner.as_str()) == to) {
                continue;
            }
            let mine: Vec<&Step> = tips().filter(|t| self.door.acts_for(&me, &t.owner)).collect();
            let tip = if to.is_none() {
                mine.first()
            } else {
                let steps: Vec<String> = mine.iter().map(|t| t.step.clone()).collect();
                let held = self.held_keys(&steps, self.store.held([id.as_str()].into_iter())?.values())?;
                mine.iter().find(|t| held.contains_key(&t.step))
            };
            let Some(tip) = tip else {
                if made {
                    out.left.push(id.clone());
                    continue;
                }
                return Err(if mine.is_empty() { LogError::NotOwner(id.clone()) } else { LogError::KeyNotHere(id.clone()) });
            };
            steps.push(KeyMove { record: id.clone(), under: tip.step.clone(), to: to.map(str::to_owned) });
            out.moved.push(id.clone());
        }
        let moves = move_keys(&steps, stamp, signer)?;
        moves.iter().try_for_each(|record| self.admit(record))?;
        // The fact is written before the key goes. A power cut between the two leaves work to finish, and
        // never a record that cannot be read for no stated reason.
        if !moves.is_empty() {
            let going: BTreeSet<String> = out.moved.iter().cloned().collect();
            let (mut records, whole) = self.whole_before(&state, &going, false)?;
            out.kept = whole.iter().map(|about| about.id.clone()).collect();
            out.kept.sort();
            records.extend(moves);
            let n = self.store.append(&records)?;
            self.up_to_now(&mut state)?;
            // The index has been told what they close, and knows no move.
            self.wrote(&state, n, || whole);
        }
        Ok(out)
    }

    /// Moves the keys to nobody. What was sealed under them cannot be opened again.
    pub fn redact(&self, ids: &[String], stamp: i64) -> Result<Moved, LogError> {
        self.move_to(ids, stamp, None)
    }

    /// Whether this key may say what a version read as: it acts for who wrote it or for who owns its key, and so may have that version
    /// redacted too.
    fn speaks_for(&self, key: &str, version: &Record, custody: Option<&Custody>) -> bool {
        let owners = custody.into_iter().flat_map(|c| c.tips.iter().map(|&at| c.steps[at].owner.as_str()));
        owners.chain([version.author.as_str()]).any(|owner| key == owner || self.door.acts_for(key, owner))
    }

    /// What the versions read as that hold only what changed since one of these, written whole, with the moves that give those records to the
    /// versions' owners. Those after them lean on them in turn, and so stay readable too. With `own` only of versions that this key
    /// wrote: whoever redacts may not have heard of them, and nobody else has to say it.
    fn whole_before(&self, state: &State, going: &BTreeSet<String>, own: bool) -> Result<(Vec<Record>, Vec<About>), LogError> {
        let none = (Vec::new(), Vec::new());
        let Some(signer) = self.signer.as_deref() else { return Ok(none) };
        let me = hex(&signer.author());
        let mut after = BTreeSet::new();
        for id in going {
            after.extend(self.store.pointing(id, Some(SUPERSEDES))?);
        }
        after.retain(|id| !going.contains(id));
        let after: Vec<Record> = self.store.held(after.iter().map(String::as_str))?.into_values().filter(|r| {
            self.door.takes_diffs(&r.concept) && base_of(r).is_some_and(|base| going.contains(base)) && (!own || r.author == me)
        }).collect();
        if after.is_empty() {
            return Ok(none);
        }
        let custody = self.custody_of(state, after.iter().map(|r| r.id.clone()).collect())?;
        let mine: Vec<&Record> = after.iter().filter(|r| self.speaks_for(&me, r, custody.get(&r.id))).collect();
        let had = self.copies_held(state, &mine)?;
        let lacking = mine.iter().filter(|r| !had.contains_key(&r.id)).map(|r| r.id.clone()).collect();
        let mut rows = self.rows_written(state, &Scan { ids: Some(lacking), ..Scan::default() }, None)?;
        rows.retain(|row| self.is_small(row));
        self.make_whole(state, &mut rows)?;
        rows.retain(|row| row.content == Content::Open);
        let mut keys = self.new_keys(rows.len(), &me)?.into_iter();
        let drafts: Vec<(Draft, Option<Key>)> = rows.into_iter().map(|Row { record: r, .. }| {
            let to = |role: &str| Relation { role: role.to_owned(), target: r.id.clone() };
            let mut refs = vec![to(WHOLE_OF), to(MADE_FROM)];
            // A door may ask for the epoch, as it did of the version.
            refs.extend(r.refs.into_iter().filter(|x| x.role == crate::members::EPOCH));
            (Draft { concept: WHOLE_VERSION.into(), stamp: r.stamp, entity: r.entity, refs, body: r.body }, keys.next())
        }).collect();
        let (mut records, mut about, mut given) = (Vec::new(), Vec::new(), Vec::new());
        for (r, (draft, _)) in seal_all(&drafts, signer)?.into_iter().zip(&drafts) {
            // A door that takes none keeps nobody from redacting.
            if self.may_write(&r) != Verdict::Yes {
                continue;
            }
            let tips = || whole_of(&r).and_then(|id| custody.get(id)).into_iter().flat_map(|c| c.tips.iter().map(|&at| &c.steps[at].owner));
            let owner = tips().find(|owner| **owner == me).or_else(|| tips().find(|owner| self.door.acts_for(&me, owner)));
            if let Some(owner) = owner.filter(|owner| **owner != me) {
                let step = KeyMove { record: r.id.clone(), under: r.id.clone(), to: Some(owner.clone()) };
                given.extend(move_keys(&[step], r.stamp, signer)?);
            }
            about.push(About { id: r.id.clone(), concept: r.concept.clone(), entities: vec![draft.entity.clone()], supersedes: Vec::new(), came: 0 });
            records.push(r);
        }
        given.iter().try_for_each(|record| self.admit(record))?;
        records.extend(given);
        Ok((records, about))
    }

    /// The records here that say what one of these versions read as, by someone who may say it, by the version's id.
    fn copies_held(&self, state: &State, versions: &[&Record]) -> Result<BTreeMap<String, BTreeSet<String>>, LogError> {
        let mut out: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        let mut custody = None;
        for version in versions {
            let found = self.store.pointing(&version.id, Some(WHOLE_OF))?;
            if found.is_empty() {
                continue;
            }
            if custody.is_none() {
                custody = Some(self.custody_of(state, versions.iter().map(|r| r.id.clone()).collect())?);
            }
            let custody = custody.as_ref().and_then(|all| all.get(&version.id));
            let held = self.store.held(found.iter().map(String::as_str))?.into_values();
            let said = held.filter(|r| r.concept == WHOLE_VERSION && whole_of(r) == Some(&version.id) && self.speaks_for(&r.author, version, custody));
            let said: BTreeSet<String> = said.map(|r| r.id).collect();
            if !said.is_empty() {
                out.insert(version.id.clone(), said);
            }
        }
        Ok(out)
    }

    /// What those of these versions read as whose base is gone, where a record that can be opened here says so. Of several the one
    /// with the first id.
    fn copies_of(&self, state: &State, versions: &[&Row]) -> Result<HashMap<String, Value>, LogError> {
        let is_gone = |row: &Row| base_of(&row.record).is_some_and(|base| state.redacted.contains_key(base) || state.moved.contains_key(base));
        let gone: Vec<&Record> = versions.iter().filter(|row| is_gone(row)).map(|row| &row.record).collect();
        let mut out = HashMap::new();
        for (id, said) in self.copies_held(state, &gone)? {
            let entity = gone.iter().find(|r| r.id == id).map(|r| &r.entity);
            let mut rows = self.rows_written(state, &Scan { ids: Some(said.into_iter().collect()), ..Scan::default() }, None)?;
            rows.sort_by(|a, b| a.record.id.cmp(&b.record.id));
            if let Some(row) = rows.into_iter().find(|row| row.content == Content::Open && Some(&row.record.entity) == entity) {
                out.insert(id, row.record.body);
            }
        }
        Ok(out)
    }

    /// What was made from these records, and what was made from that in turn.
    fn made_from(&self, ids: &BTreeSet<String>) -> Result<BTreeSet<String>, LogError> {
        let mut out = BTreeSet::new();
        let mut next: Vec<String> = ids.iter().cloned().collect();
        while let Some(id) = next.pop() {
            for made in self.store.pointing(&id, Some(MADE_FROM))? {
                if !ids.contains(&made) && out.insert(made.clone()) {
                    next.push(made);
                }
            }
        }
        Ok(out)
    }

    /// What became of records that were asked to be erased. [`receipt_of`](crate::receipt_of) makes a receipt of it.
    pub fn erasure(&self, ids: &[String]) -> Result<Erasure, LogError> {
        let state = self.now()?;
        let asked: BTreeSet<String> = ids.iter().cloned().collect();
        let all: BTreeSet<String> = self.made_from(&asked)?.into_iter().chain(asked.iter().cloned()).collect();
        // Asked of the vault too: a move may count while a key could not be destroyed yet.
        let marked = all.iter().filter(|id| state.redacted.contains_key(*id)).cloned().collect();
        let mut gone = BTreeSet::new();
        for (id, c) in self.custody_of(&state, marked)? {
            let steps = c.steps.iter().flat_map(|s| [s.step.clone(), waiting(&s.step)]);
            if self.vault.get(&steps.chain([c.made.clone()]).collect::<Vec<_>>()).map_err(LogError::Vault)?.is_empty() {
                gone.insert(id);
            }
        }
        let (erased, remains) = all.into_iter().partition::<Vec<_>, _>(|id| gone.contains(id));
        Ok(Erasure { erased: erased.into_iter().filter(|id| asked.contains(id)).collect(), remains })
    }

    /// Packs small tiles into large ones. No record is added and nothing is erased.
    pub fn cut(&self, concept: &str) -> Result<(), LogError> {
        let _state = lock(&self.state);
        self.store.cut(concept)
    }

    // Sharing.

    /// Sends the remote the tiles it may lack, with everything in them sealed, and gives how many. No key
    /// is sent. Safe to repeat, and to stop halfway.
    pub fn push(&self, remote: &dyn Remote) -> Result<usize, LogError> {
        let there: HashSet<String> = remote.list().map_err(LogError::Remote)?.into_iter().collect();
        let tiles = self.store.unsent(|id| there.contains(&remote.name_of(id)))?;
        for tile in &tiles {
            remote.put(&tile.id, &tile.bytes).map_err(LogError::Remote)?;
        }
        Ok(tiles.len())
    }

    /// This log as a source for another device, which asks for what follows the point it last had. The app
    /// carries the questions and answers between the two, and decides who may ask. Everything in it is sealed.
    pub fn served(&self) -> Served<'_> {
        Served(self)
    }

    /// Takes every tile this device has not seen, and destroys the key of every record they redact. Devices
    /// that pull from each other in any order come to hold the same records. With the place that the last pull
    /// from this source gave, only what came since is asked for.
    ///
    /// The newest come first, so that a new device has something to show early. Where the door lets some wait for what is
    /// older, the rest is taken from the oldest on, and those that waited are asked for once more. What has come can be read
    /// from another thread while the rest is on its way, and nothing waits for the source but this.
    pub fn pull(&self, remote: &dyn Source, place: Option<&Place>) -> Result<Pulled, LogError> {
        self.pull_and_tell(remote, place, &mut |_| ())
    }

    /// The same, and tells after each share that was taken in how far it is.
    pub fn pull_and_tell(
        &self,
        remote: &dyn Source,
        place: Option<&Place>,
        progress: &mut dyn FnMut(Progress),
    ) -> Result<Pulled, LogError> {
        self.pull_in_shares(remote, place, &mut |now| {
            progress(now);
            Ok(())
        })
    }

    /// `told` hears of each share once it can be read.
    pub(crate) fn pull_in_shares(&self, remote: &dyn Source, place: Option<&Place>, told: Told) -> Result<Pulled, LogError> {
        let result = self.pull_all(remote, place, told);
        // Also when nothing came: another program may have written a redaction to the same store.
        self.up_to_now(&mut lock(&self.state))?;
        result
    }

    fn pull_all(&self, remote: &dyn Source, place: Option<&Place>, told: Told) -> Result<Pulled, LogError> {
        let interest = self.interest.as_ref();
        let place = match place {
            Some(place) if covers(place.interest.as_ref(), interest) && self.store.number_of(place.here.as_deref())?.is_some() => {
                place.clone()
            }
            _ => Place::default(),
        };
        let tail = remote.since(place.of.as_deref(), interest).map_err(LogError::Remote)?;
        // Those that had to wait are older than all that came since.
        let mut names = if tail.whole { Vec::new() } else { place.again };
        names.extend(tail.names);
        let mut met = HashSet::new();
        names.retain(|name| met.insert(name.clone()));
        let seen = self.store.seen(&names, interest)?;
        let wanted: Vec<String> = names.into_iter().zip(seen).filter(|(_, seen)| !seen).map(|(name, _)| name).collect();
        let mut left: VecDeque<String> = wanted.iter().cloned().collect();
        let (mut done, of) = (0, wanted.len());
        let mut oldest_first = false;
        let mut again: BTreeSet<String> = BTreeSet::new();
        let mut waiting = BTreeSet::new();
        let mut out = Pulled::default();
        let mut taken_before = 0;
        let mut came = 0;
        loop {
            let mut arrived = Vec::new();
            let mut size = 0;
            let mut failed = None;
            // The first is small, to have something to show, and each after it may be as large as all before. Not when they come
            // oldest first: one that waits for another of its share has to come again.
            let most = if oldest_first { MOST_BYTES } else { came.clamp(MOST_BYTES, MOST_IN_A_SHARE) };
            let began = Instant::now();
            while arrived.len() < TAKEN_AT_ONCE && (size < MOST_BYTES || (size < most && began.elapsed() < SOON)) {
                let Some(name) = (if oldest_first { left.pop_front() } else { left.pop_back() }) else { break };
                match remote.get(&name) {
                    Ok(Some(bytes)) => {
                        size += bytes.len();
                        arrived.push((name, bytes));
                    }
                    // Listed, and not readable yet: the next pull asks again.
                    Ok(None) => drop(again.insert(name)),
                    Err(why) => {
                        failed = Some(why);
                        break;
                    }
                }
            }
            came += size;
            if !arrived.is_empty() {
                let mut state = lock(&self.state);
                // A report of a stolen key that was written here, or by another program, holds back what comes now.
                if self.door.stolen().is_some() {
                    self.up_to_now(&mut state)?;
                }
                // Also when the source failed halfway: what came may hold a redaction.
                let judged = self.take(arrived, remote);
                self.up_to_now(&mut state)?;
                drop(state);
                for (name, result) in judged? {
                    match result {
                        Ok(fresh) => out.taken += fresh,
                        Err(LogError::NotYet(_)) => drop(waiting.insert(name)),
                        Err(why) => {
                            again.insert(name.clone());
                            out.refused.push((name, why.to_string()));
                        }
                    }
                }
            }
            if let Some(why) = failed {
                return Err(LogError::Remote(why));
            }
            if of > 0 {
                done = done.max(of - left.len());
                told(Progress { done, of })?;
            }
            oldest_first |= !waiting.is_empty();
            if left.is_empty() {
                // What they waited for may have come after them. Each round lets in one at least, or is the last.
                if waiting.is_empty() || out.taken == taken_before {
                    break;
                }
                taken_before = out.taken;
                left = wanted.iter().filter(|name| waiting.contains(*name)).cloned().collect();
                waiting.clear();
            }
        }
        again.extend(waiting.iter().cloned());
        out.waiting = waiting.into_iter().collect();
        out.lacks = match &tail.takes {
            Takes::Unsaid => None,
            Takes::Everything => Some(Lack::Nothing),
            Takes::Only(takes) => Some(lack(interest, Some(takes))),
        };
        let again = again.into_iter().collect();
        out.place = Place { of: tail.up_to, here: self.store.point()?, again, interest: self.interest.clone() };
        Ok(out)
    }

    /// Takes what arrived together. A tile is taken whole or refused whole, whatever became of the others.
    fn take(&self, arrived: Vec<(String, Vec<u8>)>, remote: &dyn Source) -> Result<Vec<Judged>, LogError> {
        let mut out = Vec::new();
        let mut good = Vec::new();
        for (name, bytes) in arrived {
            match Tile::read(&bytes).map_err(LogError::Tile) {
                Ok(tile) if !remote.may_name(&tile.id, &name) => {
                    let why = LogError::Refused(name.clone(), "its bytes are another tile".into());
                    out.push((name, Err(why)));
                }
                Ok(tile) => match self.interest.as_ref().filter(|interest| !interest.wants(&tile)) {
                    Some(interest) => {
                        self.store.pass_over(&name, interest)?;
                        out.push((name, Ok(0)));
                    }
                    None => good.push((name, tile)),
                },
                Err(why) => out.push((name, Err(why))),
            }
        }
        let held = self.store.held(good.iter().flat_map(|(_, tile)| &tile.records).map(|r| r.id.as_str()))?;
        // One that was packed again by another device passed the door when it first came.
        let new = |r: &&Record| !held.get(&r.id).is_some_and(|have| crate::store::same(have, r));
        let fresh: Vec<Vec<&Record>> = good.iter().map(|(_, tile)| tile.records.iter().filter(new).collect()).collect();
        // The signatures first, on all cores at once: they take most of the time, and need nothing but the record.
        let mut checked = check_all(&fresh.concat()).into_iter();
        let judged: Vec<_> = fresh.iter().map(|records| self.judge(records, checked.by_ref().take(records.len()))).collect();
        drop(fresh);
        let mut welcome = Vec::new();
        for ((name, tile), judged) in good.into_iter().zip(judged) {
            match judged {
                Ok(()) => welcome.push((name, tile)),
                Err(why) => out.push((name, Err(why))),
            }
        }
        let taken = self.store.take(&welcome, held)?;
        out.extend(welcome.into_iter().map(|(name, _)| name).zip(taken));
        Ok(out)
    }

    /// Whether every record of a tile may come in, by what `check` said of each.
    fn judge(&self, records: &[&Record], checked: impl Iterator<Item = Result<Kind, Refusal>>) -> Result<(), LogError> {
        // All of them, so that the next tile's are next.
        let checked: Vec<_> = checked.collect();
        let mut later = None;
        for (r, checked) in records.iter().zip(checked) {
            checked.map_err(|why| LogError::Refused(r.id.clone(), why.to_string()))?;
            match self.may_write(r) {
                Verdict::Yes => {}
                // Looked at to the end: a record that is refused for good refuses the tile for good.
                Verdict::NotYet => later = Some(LogError::NotYet(r.id.clone())),
                Verdict::No(why) => return Err(LogError::Refused(r.id.clone(), why)),
            }
        }
        later.map_or(Ok(()), Err)
    }

    /// The records held here that this key signed: those that count, and those by a stolen key that no report names yet. Before
    /// a key is reported all of its records are in the first. A report names those that count, so give it these.
    pub fn signed_by(&self, key: &str) -> Result<(BTreeSet<String>, BTreeSet<String>), LogError> {
        let (mut counts, mut unsettled) = (BTreeSet::new(), BTreeSet::new());
        for (tile, rows) in self.store.parts(None, None)? {
            for r in rows.into_iter().map(|at| &tile.records[at]).filter(|r| r.author == key) {
                match self.door.stolen().map_or(Some(Settled::Counts), |stolen| stolen.settled(r)) {
                    Some(Settled::Counts) => drop(counts.insert(r.id.clone())),
                    Some(Settled::Refused) => {}
                    None => drop(unsettled.insert(r.id.clone())),
                }
            }
        }
        Ok((counts, unsettled))
    }

    /// The keys held of these records, to hand to a reader over a channel that keeps them secret. Each is
    /// named by the step it is held under.
    pub fn keys(&self, ids: &[String]) -> Result<Keys, LogError> {
        let state = self.now()?;
        let places: Vec<String> = ids.iter().flat_map(|id| state.places(id)).collect();
        self.held_keys(&places, self.store.held(ids.iter().map(String::as_str))?.values())
    }

    /// The keys of these records that were moved here to another owner and wait to be sent. They no longer
    /// open anything in this log.
    pub fn handover(&self, ids: &[String]) -> Result<Keys, LogError> {
        let state = self.now()?;
        let steps: Vec<String> = ids.iter().filter(|id| state.moved.contains_key(*id)).flat_map(|id| state.places(id)).collect();
        let mut held = self.vault.get(&steps.iter().map(|s| waiting(s)).collect::<Vec<_>>())?;
        Ok(steps.into_iter().filter_map(|step| held.remove(&waiting(&step)).map(|key| (step, key))).collect())
    }

    /// Destroys the keys that waited for these records' new owner. Call it once the owner says that they have
    /// them: nobody else can give the key back.
    pub fn handed(&self, ids: &[String]) -> Result<(), LogError> {
        let state = self.now()?;
        let names: Vec<String> = ids.iter().flat_map(|id| state.places(id)).map(|step| waiting(&step)).collect();
        Ok(self.vault.destroy(&names)?)
    }

    /// Takes keys from another holder.
    pub fn accept(&self, keys: &Keys) -> Result<Accepted, LogError> {
        let (mut fitting, refused) = self.fitting(keys)?;
        Ok(Accepted { taken: self.put_away(&mut fitting)?.len(), refused })
    }

    /// Those of these keys that open what they are named after, to `put_away`, and the names of the others.
    pub(crate) fn fitting(&self, keys: &Keys) -> Result<(Fitting, Vec<String>), LogError> {
        let state = self.now()?;
        let steps = self.store.places(keys.keys().map(String::as_str), None)?;
        // Most keys have the name of their record, which is then at hand already.
        let mut records: HashMap<&str, &Record> = HashMap::with_capacity(keys.len());
        let mut moved: HashMap<&str, String> = HashMap::new();
        for r in records_in(&steps) {
            if r.concept == KEY_MOVE {
                moved.insert(&r.id, moved_record(r)?);
            } else {
                records.insert(&r.id, r);
            }
        }
        let others = self.store.places(moved.values().map(String::as_str).filter(|id| !records.contains_key(id)), None)?;
        records.extend(records_in(&others).map(|r| (r.id.as_str(), r)));
        let mut good = Fitting::new();
        let mut refused = Vec::new();
        for (step, key) in keys {
            let r = records.get(moved.get(step.as_str()).map_or(step.as_str(), String::as_str));
            match r.filter(|r| state.places(&r.id).contains(step) && crate::sealed::key_hash(r) == Some(key.hash())) {
                Some(r) => drop(good.insert(step.clone(), (r.id.clone(), key.clone()))),
                None => refused.push(step.clone()),
            }
        }
        Ok((good, refused))
    }

    /// Puts these keys in the vault in one write, and names them. One whose record was redacted or moved on since it was
    /// found to fit is left out: it was destroyed here, and must not come back.
    pub(crate) fn put_away(&self, keys: &mut Fitting) -> Result<Vec<String>, LogError> {
        let mut state = self.now()?;
        let mut good = Keys::new();
        let mut named = BTreeSet::new();
        for (step, (id, key)) in std::mem::take(keys) {
            if state.places(&id).contains(&step) {
                good.insert(step, key);
                named.insert(id);
            }
        }
        if !good.is_empty() {
            self.keep_for(&mut state, named, &good)?;
            self.up_to_now(&mut state)?;
        }
        Ok(good.into_keys().collect())
    }

    /// Which of these names of keys no longer open anything, and which cannot be told yet.
    pub(crate) fn gone(&self, steps: &[String]) -> Result<Gone, LogError> {
        let state = self.now()?;
        let mut record_of = HashMap::new();
        for (step, r) in self.store.held(steps.iter().map(String::as_str))? {
            let id = if r.concept == KEY_MOVE { moved_record(&r)? } else { r.id };
            record_of.insert(step, id);
        }
        let custody = self.custody_of(&state, record_of.values().cloned().collect())?;
        let mut out = Gone::default();
        for step in steps {
            let id = record_of.get(step);
            let found = id.and_then(|id| Some((state.places(id), custody.get(id)?)));
            match found {
                Some((live, _)) if live.contains(step) => {}
                // Reached from the record, and followed by another move or by a redaction.
                Some((_, c)) if !c.redactions.is_empty() || c.steps.iter().any(|s| s.step == *step) => out.gone.push(step.clone()),
                // Its record, or a move before it, is not held yet, and the key may still be good.
                _ => out.unknown.push(step.clone()),
            }
        }
        Ok(out)
    }

    /// Whether the vault has every one of these keys.
    pub(crate) fn holds_all(&self, keys: &Keys) -> Result<bool, LogError> {
        let _state = lock(&self.state);
        let steps: Vec<String> = keys.keys().cloned().collect();
        let records = self.store.held(steps.iter().map(String::as_str))?;
        Ok(self.held_keys(&steps, records.values())?.len() == steps.len())
    }

    /// How many moves of keys, to nobody too, count here. It only grows.
    pub(crate) fn moves(&self) -> usize {
        lock(&self.state).moves
    }

    pub(crate) fn unsent(&self, there: impl Fn(&str) -> bool) -> Result<Vec<Arc<Tile>>, LogError> {
        let _state = lock(&self.state);
        self.store.unsent(there)
    }

    /// The tiles that came since a point, and the point now. `None` when the point is none of this log's.
    #[allow(clippy::type_complexity)]
    pub(crate) fn came_since(&self, point: Option<&str>) -> Result<Option<(Vec<String>, Option<String>)>, LogError> {
        let _state = lock(&self.state);
        let Some(from) = point.map(|point| self.store.number_of(Some(point))).transpose()?.flatten() else { return Ok(None) };
        let last = self.store.last()?;
        let point = if last == 0 { None } else { Some(self.store.event(last)?.0) };
        Ok(Some((self.store.came(from, last)?, point)))
    }

    /// The last tile that came, and the point of the last write, which may have brought only keys.
    pub(crate) fn newest(&self) -> Result<(Option<String>, Option<String>), LogError> {
        let mut up_to = None;
        for n in (1..=self.store.last()?).rev() {
            let (point, mut event) = self.store.event(n)?;
            up_to = up_to.or(Some(point));
            if let Some(tile) = event.tiles.pop() {
                return Ok((Some(tile), up_to));
            }
        }
        Ok((None, up_to))
    }

    pub(crate) fn tiles(&self, ids: &[String]) -> Result<Vec<Arc<Tile>>, LogError> {
        let _state = lock(&self.state);
        self.store.load(ids)
    }

    /// The keys held of the records in these tiles, and of those that moves in them name.
    pub(crate) fn keys_in<'t>(&self, tiles: impl Iterator<Item = &'t Tile>) -> Result<Keys, LogError> {
        let mut ids = BTreeSet::new();
        for r in tiles.flat_map(|tile| &tile.records) {
            ids.insert(if r.concept == KEY_MOVE { moved_record(r)? } else { r.id.clone() });
        }
        self.keys(&ids.into_iter().collect::<Vec<_>>())
    }

    /// Notes the names under which a mailbox has tiles that came from here, so that they are not fetched back, and what is
    /// on sheets of its keys.
    pub(crate) fn sent(&self, names: impl Iterator<Item = String>, sheets: BTreeMap<String, Vec<u8>>) -> Result<(), LogError> {
        let _state = lock(&self.state);
        self.store.note_seen(names, sheets)
    }

    pub(crate) fn on_sheets(&self, names: &[String]) -> Result<Vec<Option<Vec<u8>>>, LogError> {
        self.store.on_sheets(names)
    }

    /// Every step that `gone` may call gone: the records that were redacted or moved, and the moves that handed them on.
    pub(crate) fn closed_steps(&self) -> Result<HashSet<String>, LogError> {
        let state = self.now()?;
        let mut out = HashSet::new();
        for id in state.redacted.keys().chain(state.moved.keys()) {
            // Moves that do not count yet too: a key may have come under one of them.
            out.extend(self.store.pointing(id, Some("moves"))?);
            out.insert(id.clone());
        }
        Ok(out)
    }

    /// Destroys every key that the log says was redacted or has moved on. Opening, moving and pulling do it
    /// already, each for what is new. This goes through everything again, so call it after one of them failed, or when
    /// the door has learned who acts for whom.
    pub fn settle(&self) -> Result<(), LogError> {
        let state = &mut lock(&self.state);
        // Without a note, an opening after this was cut short does it again.
        self.vault.set_note(STATE, b"")?;
        *lock(&self.noted) = Noted { at: u64::MAX, ..Noted::default() };
        self.finish(state)?;
        *lock(&self.noted) = Noted::default();
        self.note(state, 1);
        self.up_to_now(state)
    }

    /// Checks every record held here once more: that its id is the hash of its content, and that its author signed
    /// it. A record is checked when it comes in and a tile is checked against its name when it is read, so reading
    /// does not do this. It finds what somebody changed in the store itself.
    pub fn verify(&self) -> Result<Verified, LogError> {
        let point = self.store.point()?;
        let n = self.store.number_of(point.as_deref())?.ok_or(LogError::Damaged)?;
        let among: HashSet<String> = self.store.came(0, n)?.into_iter().collect();
        let mut out = Verified { point, records: 0, refused: Vec::new() };
        for names in self.store.names_among(Some(&among))?.chunks(READ_AT_ONCE) {
            let tiles = self.store.load(names)?;
            let records: Vec<&Record> = tiles.iter().flat_map(|tile| &tile.records).collect();
            out.records += records.len();
            let checked = check_all(&records);
            out.refused.extend(records.iter().zip(checked).filter_map(|(r, c)| Some((r.id.clone(), c.err()?))));
        }
        Ok(out)
    }

    // Reading.

    /// The records that match, opened where they can be, in the order of their stamps and ids.
    pub fn scan(&self, s: &Scan) -> Result<Vec<Row>, LogError> {
        self.rows(&*self.now()?, s, None)
    }

    /// The same records with each version as it was written, so that one that holds only what changed is given as that. Whoever writes
    /// the next version sees here how many lean on each other ([`crate::diff_of`]).
    pub fn written(&self, s: &Scan) -> Result<Vec<Row>, LogError> {
        self.rows_written(&*self.now()?, s, None)
    }

    /// The point this log has reached, or `None` when nothing was written yet. It means nothing to another log.
    pub fn point(&self) -> Result<Option<String>, LogError> {
        self.store.point()
    }

    /// Names the point this log has reached, and gives it. Nothing is copied: tiles never change, so the
    /// snapshot and the log share them. A name is given once.
    pub fn snapshot(&self, name: &str) -> Result<Option<String>, LogError> {
        let point = self.store.point()?;
        self.store.name_point(name, point.as_deref())?;
        Ok(point)
    }

    /// Every snapshot's point, by its name.
    pub fn snapshots(&self) -> Result<BTreeMap<String, Option<String>>, LogError> {
        self.store.named_points()
    }

    /// The records held here by a point, opened with the keys held now. So what was redacted or moved since
    /// is closed in every snapshot too, and a key that came later opens what had already come.
    pub fn as_of(&self, point: Option<&str>) -> Result<Past<'_>, LogError> {
        let n = self.store.number_of(point)?.ok_or_else(|| LogError::NoSuchPoint(point.unwrap_or_default().to_owned()))?;
        Ok(Past { log: self, at: n, among: OnceLock::new() })
    }

    /// The latest rows of an entity in one concept: those held, less those that another names as replaced
    /// and those that were deleted. Only a record of the same concept and entity replaces or ends one, and it ends one once
    /// the request that it answers is held and asks for that record, as in PrismQL. What ends a record is no version itself.
    pub fn heads(&self, concept: &str, entity: &str) -> Result<Heads, LogError> {
        self.heads_in(concept, entity, None, None)
    }

    /// The latest rows of an entity as of a stamp, by all that is held now: of the records stamped at or before it, those that `heads`
    /// would give. A correction that was written in time and came late counts, which [`Log::as_of`] does not know yet. It reads
    /// every version of the entity. For a concept that is asked this often, [`crate::VersionedTables`] keeps it as a column.
    pub fn heads_as_of(&self, concept: &str, entity: &str, stamp: i64) -> Result<Heads, LogError> {
        self.heads_in(concept, entity, None, Some(stamp))
    }

    /// What the records of an entity come to, by the archetype that the door gives its concept: a sum, a union, the latest version, or each
    /// part of a product by its own. Without versions it reads every record of the entity the first time, and after that only what was written
    /// since. A shape with `Numerical` or `Categorical` in it, which keep every record, reads them all each time. What is kept for this stays in
    /// memory, and is never written or sent.
    ///
    /// It knows nothing of time, so of an ephemeral concept it gives the last, which may have ended.
    pub fn value(&self, concept: &str, entity: &str) -> Result<Folded, LogError> {
        let refused = |why: String| LogError::Refused(concept.to_owned(), why);
        let archetype = self.door.archetype(concept).ok_or_else(|| refused("it does not say how its records merge".into()))?;
        let name = (concept.to_owned(), entity.to_owned());
        let mut read_up_to = None;
        let mut rows = if matches!(archetype, Archetype::Versioned(_)) {
            self.heads(concept, entity)?.rows
        } else {
            let state = self.now()?;
            let kept = lock(&self.values).remove(&name);
            let now = kept.map(|kept| self.carried_on(&state, archetype, &name, kept)).transpose()?.flatten();
            if let Some(now) = now {
                let value = now.value.clone();
                lock(&self.values).insert(name, now);
                return Ok(Folded { value: Some(value), others: Vec::new() });
            }
            if archetype.carries_on() && !self.door.takes_diffs(concept) {
                read_up_to = Some((self.store.last()?, self.forgotten.load(Ordering::Relaxed)));
            }
            let about = Scan { concepts: Some(vec![concept.to_owned()]), entities: Some(vec![entity.to_owned()]), ..Scan::default() };
            let mut rows = self.rows(&state, &about, None)?;
            let (ended, _) = self.ended(&state, concept, &rows, None, None, None)?;
            rows.retain(|row| !ended.contains(&row.record.id) && !row.record.refs.iter().any(|x| x.role == RETRACTS));
            rows
        };
        rows.retain(|row| row.content == Content::Open);
        let bodies: Vec<&Value> = rows.iter().map(|row| &row.record.body).collect();
        let value = archetype.merge(&bodies).map_err(refused)?;
        if let (Some((at, forgotten)), Some(value), Some(last)) = (read_up_to, &value, rows.last()) {
            let mut values = lock(&self.values);
            if values.len() >= MOST_VALUES {
                values.clear();
            }
            // What could be read may have changed since it was, by another thread.
            if self.forgotten.load(Ordering::Relaxed) == forgotten {
                values.insert(name, Running { value: value.clone(), last: (last.record.stamp, last.record.id.clone()), at });
            }
        }
        let others = match archetype {
            Archetype::Versioned(_) => rows.into_iter().rev().skip(1).collect(),
            Archetype::Of(_) => Vec::new(),
        };
        Ok(Folded { value, others })
    }

    /// What an entity's records come to with those that came since, or `None` when it has to be read whole.
    fn carried_on(&self, state: &State, archetype: &Archetype, name: &(String, String), kept: Running) -> Result<Option<Running>, LogError> {
        let (concept, entity) = name;
        let last = self.store.last()?;
        if last < kept.at || last - kept.at > MOST_SINCE {
            return Ok(None);
        }
        let mut came = Vec::new();
        for n in kept.at + 1..=last {
            let (_, event) = self.store.event(n)?;
            if !event.keys.is_empty() {
                return Ok(None);
            }
            for (tile, rows) in self.store.brought_by(&event.tiles)? {
                for r in rows.iter().map(|&at| &tile.records[at]) {
                    // One that ends another, or is part of that, or that moves a key.
                    if r.concept == KEY_MOVE || r.refs.iter().any(|x| [RETRACTS, "asks", "answers"].contains(&x.role.as_str())) {
                        return Ok(None);
                    }
                    if r.concept == *concept {
                        came.push(r.id.clone());
                    }
                }
            }
        }
        if came.is_empty() {
            return Ok(Some(Running { at: last, ..kept }));
        }
        let about = Scan { ids: Some(came), concepts: Some(vec![concept.clone()]), entities: Some(vec![entity.clone()]), ..Scan::default() };
        let rows = self.rows(state, &about, None)?;
        let place = |row: &Row| (row.record.stamp, row.record.id.clone());
        let (Some(first), Some(newest)) = (rows.iter().map(place).min(), rows.iter().map(place).max()) else {
            return Ok(Some(Running { at: last, ..kept }));
        };
        if first <= kept.last && !archetype.in_any_order() {
            return Ok(None);
        }
        let bodies: Vec<&Value> = std::iter::once(&kept.value).chain(rows.iter().map(|row| &row.record.body)).collect();
        // When they cannot be merged, reading them whole says why.
        let value = archetype.merge(&bodies).ok().flatten();
        Ok(value.map(|value| Running { value, last: newest.max(kept.last), at: last }))
    }

    /// Lets go of every value, since what can be read has changed.
    fn forget_values(&self) {
        self.forgotten.fetch_add(1, Ordering::Relaxed);
        lock(&self.values).clear();
    }

    fn heads_in(&self, concept: &str, entity: &str, past: Option<&Past>, until: Option<i64>) -> Result<Heads, LogError> {
        let state = self.now()?;
        // The index goes by what each record says for itself. It does not know of a version that cannot be made whole, which then
        // leaves a doubt about those it replaces, as any closed record does.
        match self.heads_by(&state, concept, entity, past, until, !entity.is_empty() && until.is_none())? {
            Some(heads) => Ok(heads),
            None => Ok(self.heads_by(&state, concept, entity, past, until, false)?.expect("every version was read")),
        }
    }

    /// `None` when it was to ask the index, and that named a version that cannot be made whole.
    fn heads_by(&self, state: &State, concept: &str, entity: &str, past: Option<&Past>, until: Option<i64>, known: bool) -> Result<Option<Heads>, LogError> {
        let in_time = |row: &Row| until.is_none_or(|until| row.record.stamp <= until);
        let concepts = Some(vec![concept.to_owned()]);
        // The index knows which those are, now and at any point. Of the log's own records every version is read.
        // It goes by writes and not by stamps, so as of a stamp every version is read too.
        let ids = known.then(|| self.find_heads(state, concept, entity, past.map(|past| past.at))).transpose()?;
        let among = if known { None } else { past.map(Past::among).transpose()? };
        let about = Scan { ids, concepts: concepts.clone(), entities: Some(vec![entity.to_owned()]), ..Scan::default() };
        let mut rows = self.rows_written(state, &about, among)?;
        self.make_whole(state, &mut rows)?;
        let held = rows.len();
        rows.retain(|row| row.content == Content::Open);
        if known && rows.len() < held {
            return Ok(None);
        }
        rows.retain(in_time);
        let replaced = |rows: &[Row]| -> HashSet<String> {
            let refs = rows.iter().flat_map(|row| &row.record.refs);
            refs.filter(|x| x.role == SUPERSEDES).map(|x| x.target.clone()).collect()
        };
        let superseded = replaced(&rows);
        rows.retain(|row| !superseded.contains(&row.record.id) && !row.record.refs.iter().any(|x| x.role == RETRACTS));
        let (ended, mut doubted) = self.ended(state, concept, &rows, past, among, until)?;
        rows.retain(|row| !ended.contains(&row.record.id));
        // Whatever else says it replaces one of these is about another entity, or cannot be read here.
        let mut others = Vec::new();
        for row in &rows {
            others.extend(self.store.pointing(&row.record.id, Some(SUPERSEDES))?);
        }
        if let Some(past) = past.filter(|_| known) {
            others = self.come_by(others, past.at)?;
        }
        let mut closed = self.rows(state, &Scan { ids: Some(others), concepts, ..Scan::default() }, among)?;
        closed.retain(|row| row.content != Content::Open && in_time(row));
        doubted.extend(replaced(&closed));
        let doubted: BTreeSet<String> = rows.iter().map(|row| row.record.id.clone()).filter(|id| doubted.contains(id)).collect();
        Ok(Some(Heads { rows, doubted: doubted.into_iter().collect() }))
    }

    /// Which of these rows of one entity a held record ends, and which one ends that cannot be read here.
    fn ended(
        &self,
        state: &State,
        concept: &str,
        rows: &[Row],
        past: Option<&Past>,
        among: Among,
        until: Option<i64>,
    ) -> Result<(HashSet<String>, HashSet<String>), LogError> {
        let (mut ended, mut doubted) = (HashSet::new(), HashSet::new());
        let read = |ids: Vec<String>, concepts: Option<Vec<String>>| -> Result<Vec<Row>, LogError> {
            // Without `among` the past is told apart by the index.
            let ids = match past.filter(|_| among.is_none()) {
                Some(past) => self.come_by(ids, past.at)?,
                None => ids,
            };
            let mut rows = self.rows(state, &Scan { ids: Some(ids), concepts, ..Scan::default() }, among)?;
            rows.retain(|row| until.is_none_or(|until| row.record.stamp <= until));
            Ok(rows)
        };
        for Row { record: old, .. } in rows {
            let by = self.store.pointing(&old.id, Some(RETRACTS))?;
            if by.is_empty() {
                continue;
            }
            let is_about = |row: &Row| row.content != Content::Open || row.record.entity == old.entity;
            for by in read(by, Some(vec![concept.to_owned()]))?.iter().filter(|by| is_about(by)) {
                let requests: Vec<String> = targets(&by.record, "answers").map(str::to_owned).collect();
                if requests.is_empty() || read(requests, None)?.iter().any(|request| is_about(request) && asks_for(&request.record, old)) {
                    if by.content == Content::Open { &mut ended } else { &mut doubted }.insert(old.id.clone());
                }
            }
        }
        Ok((ended, doubted))
    }

    /// The records of a concept that are ended by one that answers a request which a write after this number brought.
    fn asked_since(&self, at: u64, up_to: u64, concept: &str) -> Result<Vec<String>, LogError> {
        let mut out = Vec::new();
        let mut came = BTreeSet::new();
        for n in at + 1..=up_to {
            came.append(&mut self.touched(n)?);
        }
        let of = |ids: &mut dyn Iterator<Item = &str>, pick: &mut dyn FnMut(&Record)| -> Result<(), LogError> {
            let places = self.store.places(ids, None)?;
            places.iter().flat_map(|(tile, rows)| rows.iter().map(|&at| &tile.records[at])).for_each(pick);
            Ok(())
        };
        let mut requests = Vec::new();
        of(&mut came.iter().map(String::as_str), &mut |r| requests.extend(targets(r, "asks").next().map(|_| r.id.clone())))?;
        for request in requests {
            let by = self.store.pointing(&request, Some("answers"))?;
            of(&mut by.iter().map(String::as_str), &mut |r| {
                if r.concept == concept {
                    out.extend(targets(r, RETRACTS).map(str::to_owned));
                }
            })?;
        }
        Ok(out)
    }

    /// The entities of a concept whose latest rows may have changed since a write, each with the latest it has now. A screen
    /// that shows "the latest" asks this with the number it was given last, or 0 at first, and never reads a history.
    pub fn latest_since(&self, at: u64, concept: &str) -> Result<Latest, LogError> {
        let concepts = [concept.to_owned()];
        let (up_to, rows) = self.rows_since(at, &concepts)?;
        let mut entities = BTreeSet::new();
        let (mut closed, mut under) = (Vec::new(), Vec::new());
        for row in rows {
            if row.content == Content::Open {
                entities.insert(row.record.entity);
            } else {
                // Its entity cannot be read here. What it replaces may still tell.
                under.extend(replaced_by(&row.record));
                under.extend(targets(&row.record, RETRACTS).map(str::to_owned));
                closed.push(row.record.id);
            }
        }
        if at > 0 {
            under.extend(self.asked_since(at, up_to, concept)?);
        }
        let old = self.scan(&Scan { ids: Some(under), concepts: Some(concepts.to_vec()), ..Scan::default() })?;
        entities.extend(old.into_iter().filter(|row| row.content == Content::Open).map(|row| row.record.entity));
        let entities = entities.into_iter().map(|entity| Ok((entity.clone(), self.heads(concept, &entity)?)));
        Ok(Latest { up_to, entities: entities.collect::<Result<_, LogError>>()?, closed })
    }

    /// The number of the last write here. It belongs to this device and orders nothing between two.
    pub fn last(&self) -> Result<u64, LogError> {
        self.store.last()
    }

    /// Brings a projection up to the log: applies each write after the number it holds. Call it after every
    /// write and once at the start, and nothing is missed however the program stopped.
    pub fn follow(&self, projection: &mut dyn Projection) -> Result<u64, LogError> {
        let state = self.now()?;
        let last = self.store.last()?;
        let at = projection.at().map_err(LogError::Projection)?;
        if at > last {
            return Err(LogError::Ahead);
        }
        for n in at + 1..=last {
            let mut ids = self.touched(n)?;
            // Each is told as it stands now, not as it stood then, so doing this again changes nothing and
            // what was redacted since is never shown on the way.
            let mut rows = self.rows(&state, &Scan { ids: Some(ids.iter().cloned().collect()), ..Scan::default() }, None)?;
            let small = rows.iter().filter(|row| self.door.takes_diffs(&row.record.concept)).map(|row| row.record.id.clone());
            // The key of what a version read as opens that version.
            let whole = || rows.iter().filter(|row| row.record.concept == WHOLE_VERSION).filter_map(|row| whole_of(&row.record)).map(str::to_owned);
            let mut leaning = self.leaning(&state, &small.chain(whole()).collect())?;
            leaning.extend(whole());
            leaning.retain(|id| !ids.contains(id));
            if !leaning.is_empty() {
                rows.extend(self.rows(&state, &Scan { ids: Some(leaning.iter().cloned().collect()), ..Scan::default() }, None)?);
                ids.append(&mut leaning);
            }
            let mut changes = Vec::with_capacity(ids.len());
            for row in rows {
                if row.content == Content::Open && row.record.concept != KEY_MOVE && row.record.concept != SIGNATURE {
                    ids.remove(&row.record.id);
                    changes.push(Change::Show(row.record));
                }
            }
            changes.extend(ids.into_iter().map(Change::Hide));
            projection.apply(n, &changes).map_err(LogError::Projection)?;
        }
        Ok(last)
    }

    /// The records that a write brought or says something of.
    fn touched(&self, n: u64) -> Result<BTreeSet<String>, LogError> {
        let (_, event) = self.store.event(n)?;
        let mut ids: BTreeSet<String> = event.keys.into_iter().collect();
        for tile in event.tiles {
            for r in self.store.brought(&tile)? {
                // A move or a signature says something of another record, which is then looked at again.
                if r.concept == KEY_MOVE || r.concept == SIGNATURE {
                    ids.extend(r.refs.into_iter().next().map(|x| x.target));
                } else if r.concept == WHOLE_VERSION {
                    ids.extend(whole_of(&r).map(str::to_owned));
                    ids.insert(r.id);
                } else if r.concept == STOLEN_KEY {
                    // So may a report, of the records it names and of those whose keys they moved.
                    let named: Vec<String> = r.refs.into_iter().map(|x| x.target).collect();
                    for m in self.store.held(named.iter().map(String::as_str))?.into_values() {
                        ids.insert(if m.concept == KEY_MOVE { moved_record(&m)? } else { m.id });
                    }
                    ids.insert(r.id);
                } else {
                    ids.insert(r.id);
                }
            }
        }
        Ok(ids)
    }

    /// The records of these concepts that the writes after a number brought or say something of, each as it stands
    /// now, with the number of the last write.
    pub(crate) fn rows_since(&self, at: u64, concepts: &[String]) -> Result<(u64, Vec<Row>), LogError> {
        let state = self.now()?;
        let last = self.store.last()?;
        if at > last {
            return Err(LogError::Ahead);
        }
        let mut s = Scan { concepts: Some(concepts.to_vec()), ..Scan::default() };
        if at > 0 {
            let mut ids = BTreeSet::new();
            for n in at + 1..=last {
                ids.append(&mut self.touched(n)?);
            }
            if concepts.iter().any(|concept| self.door.takes_diffs(concept)) {
                let about: Vec<String> = self.store.held(ids.iter().map(String::as_str))?.into_values().filter(|r| r.concept == WHOLE_VERSION).filter_map(|r| whole_of(&r).map(str::to_owned)).collect();
                ids.extend(about);
                ids.append(&mut self.leaning(&state, &ids)?);
            }
            s.ids = Some(ids.into_iter().collect());
        }
        Ok((last, self.rows(&state, &s, None)?))
    }

    /// The versions that hold only what changed since one of these, or since another such version: they open and close as it does.
    fn leaning(&self, state: &State, ids: &BTreeSet<String>) -> Result<BTreeSet<String>, LogError> {
        let mut out = BTreeSet::new();
        let mut next: Vec<String> = ids.iter().cloned().collect();
        while !next.is_empty() {
            let mut after = BTreeSet::new();
            for id in &next {
                after.extend(self.store.pointing(id, Some(SUPERSEDES))?);
            }
            after.retain(|id| !ids.contains(id) && !out.contains(id));
            if after.is_empty() {
                break;
            }
            let of: HashSet<String> = next.into_iter().collect();
            let rows = self.rows_written(state, &Scan { ids: Some(after.into_iter().collect()), ..Scan::default() }, None)?;
            next = rows.into_iter().filter(|row| self.is_small(row) && base_of(&row.record).is_some_and(|base| of.contains(base))).map(|row| row.record.id).collect();
            out.extend(next.iter().cloned());
        }
        Ok(out)
    }

    /// Whether a row holds only what changed.
    fn is_small(&self, row: &Row) -> bool {
        row.content == Content::Open && is_diff(&row.record.body) && self.door.takes_diffs(&row.record.concept)
    }

    /// What they were made of is read as it stands now, whatever these were read for.
    pub(crate) fn make_whole(&self, state: &State, rows: &mut [Row]) -> Result<(), LogError> {
        let read = |ids| self.rows_written(state, &Scan { ids: Some(ids), ..Scan::default() }, None);
        make_whole(rows, |row| self.is_small(row), read, |versions| self.copies_of(state, versions), |concept, whole| self.door.content(concept, whole))
    }

    fn rows(&self, state: &State, s: &Scan, among: Among) -> Result<Vec<Row>, LogError> {
        let mut rows = self.rows_written(state, s, among)?;
        self.make_whole(state, &mut rows)?;
        // One that was closed by this has no entity to match.
        if s.entities.is_some() {
            rows.retain(|row| row.content == Content::Open);
        }
        Ok(rows)
    }

    pub(crate) fn rows_written(&self, state: &State, s: &Scan, among: Among) -> Result<Vec<Row>, LogError> {
        let ids: Option<Vec<String>> = match (&s.ids, &s.targets) {
            (Some(ids), _) => Some(ids.clone()),
            (None, Some(targets)) => {
                Some(targets.iter().map(|t| self.store.pointing(t, None)).collect::<Result<Vec<_>, _>>()?.into_iter().flatten().collect())
            }
            // The log's own records have no entity, and the index does not know them.
            (None, None) => match &s.entities {
                Some(entities) if !entities.iter().any(String::is_empty) => Some(self.find(state, s.concepts.as_deref(), entities)?),
                _ => None,
            },
        };
        let has = |of: &Option<Vec<String>>, x: &String| of.as_ref().is_none_or(|of| of.contains(x));
        let mut out: Vec<Row> = Vec::new();
        let with = |parts: &[Part]| {
            let records: Vec<&Record> = parts
                .iter()
                .flat_map(|(tile, rows)| rows.iter().map(|&at| &tile.records[at]))
                .filter(|r| has(&s.concepts, &r.concept))
                .filter(|r| s.targets.as_ref().is_none_or(|of| r.refs.iter().any(|x| of.contains(&x.target))))
                .filter(|r| !is_open(&r.concept) || state.signed.contains(&(r.author.clone(), r.id.clone())))
                .collect();
            let places: Vec<String> = records.iter().flat_map(|r| state.places(&r.id)).collect();
            let keys = self.held_keys(&places, records.iter().copied())?;
            let rows = records.into_iter().map(|r| self.row(state, &keys, r));
            out.extend(rows.filter(|row| has(&s.entities, &row.record.entity) && (s.entities.is_none() || row.content == Content::Open)));
            Ok(())
        };
        match &ids {
            Some(ids) => self.store.each_of_places(ids.iter().map(String::as_str), among, with)?,
            None => self.store.each_of_parts(s.concepts.as_deref(), among, with)?,
        }
        out.sort_by(|a, b| a.record.stamp.cmp(&b.record.stamp).then_with(|| a.record.id.cmp(&b.record.id)));
        Ok(out)
    }

    fn row(&self, state: &State, keys: &Keys, stored: &Record) -> Row {
        if is_open(&stored.concept) || stored.concept == KEY_MOVE || stored.concept == SIGNATURE {
            return Row { record: stored.clone(), content: Content::Open };
        }
        let closed = |content| Row { record: Record { entity: String::new(), body: Value::Null, ..stored.clone() }, content };
        let show = |read: Result<Opened, String>| match read {
            Ok(opened) => Row { record: Record { entity: opened.entity, body: opened.body, ..stored.clone() }, content: Content::Open },
            Err(why) => closed(Content::Invalid(why)),
        };
        if state.refused.contains(&stored.id) && !state.redacted.contains_key(&stored.id) {
            return closed(Content::Invalid(BY_A_THIEF.into()));
        }
        if let Some(open) = read_stored(stored) {
            return show(self.content(&stored.concept, open));
        }
        if let Some(by) = state.redacted.get(&stored.id) {
            return closed(Content::Redacted(by.clone()));
        }
        let Some(key) = state.places(&stored.id).iter().find_map(|step| keys.get(step)) else {
            return closed(state.moved.get(&stored.id).map_or(Content::Sealed, |steps| Content::Moved(steps.clone())));
        };
        match open_stored(stored, key) {
            Err(Error::WrongKey) => closed(Content::Sealed),
            opened => show(opened.map_err(|e| e.to_string()).and_then(|opened| self.content(&stored.concept, opened))),
        }
    }

    // The index of entities.

    /// The records that may be about one of these entities.
    fn find(&self, state: &State, concepts: Option<&[String]>, entities: &[String]) -> Result<Vec<String>, LogError> {
        let mut indexed = lock(&self.index);
        self.bring(state, &mut indexed, self.store.last()?)?;
        let mut out = BTreeSet::new();
        for entity in entities {
            let each: Vec<Option<&str>> = concepts.map_or(vec![None], |c| c.iter().map(|c| Some(c.as_str())).collect());
            for concept in each {
                out.extend(indexed.index.find(concept, entity, None).map_err(LogError::Index)?);
                // A later version of the app may read what the one that made the index did not.
                out.extend(indexed.index.find(concept, UNREAD, None).map_err(LogError::Index)?);
            }
        }
        Ok(out.into_iter().collect())
    }

    /// The records that may be the latest of this entity, or that may have been when the write `at` had come.
    fn find_heads(&self, state: &State, concept: &str, entity: &str, at: Option<u64>) -> Result<Vec<String>, LogError> {
        let mut indexed = lock(&self.index);
        self.bring(state, &mut indexed, self.store.last()?)?;
        let mut out = indexed.index.heads(concept, entity, at).map_err(LogError::Index)?;
        // One of these may be read by now, and be a version or replace one. What replaces it may be known already.
        let mut unread = indexed.index.find(Some(concept), UNREAD, at).map_err(LogError::Index)?;
        let replaced = indexed.index.replaced(concept, entity, &unread, at).map_err(LogError::Index)?;
        unread.retain(|id| !replaced.contains(id));
        out.extend(unread);
        Ok(out)
    }

    /// Those of these records that had come by a write. The index has to be up to date.
    fn come_by(&self, ids: Vec<String>, at: u64) -> Result<Vec<String>, LogError> {
        let came = self.numbers(&lock(&self.index), ids.iter().map(String::as_str))?;
        Ok(ids.into_iter().filter(|id| came.get(id).is_some_and(|n| *n <= at)).collect())
    }

    /// The number of the write that brought each of these records. One is left out when the index has not come to it.
    fn numbers<'i>(&self, indexed: &Indexed, ids: impl Iterator<Item = &'i str>) -> Result<HashMap<String, u64>, LogError> {
        let (ids, tiles): (Vec<String>, Vec<String>) = self.store.tiles_of(ids)?.into_iter().unzip();
        let came = indexed.index.came(&tiles).map_err(LogError::Index)?;
        Ok(ids.into_iter().zip(came).filter_map(|(id, n)| Some((id, n?))).collect())
    }

    /// Tells the index of a write that was made here, so that no reader has to wait while it catches up. It is a shortcut:
    /// when the index is further behind, or fails, a read or `warm` brings it up.
    fn wrote(&self, state: &State, wrote: Option<Wrote>, about: impl FnOnce() -> Vec<About>) {
        let Some(Wrote { n, tiles, records }) = wrote else { return };
        let mut indexed = lock(&self.index);
        if self.reached(&mut indexed).ok() != Some(n - 1) {
            return;
        }
        let mut about = about();
        // The first write takes in what a log from before numbers held, and a commitment may have been held already.
        let more = n == 1 && self.store.event(1).map_or(true, |(_, event)| event.tiles.len() != tiles.len());
        if more || records < about.len() {
            let _ = self.bring(state, &mut indexed, n);
            return;
        }
        about.iter_mut().for_each(|about| about.came = n);
        let tiles: Vec<Arrival> = tiles.into_iter().map(|tile| (tile, n)).collect();
        if indexed.index.note(&about, &tiles).is_err() {
            return;
        }
        indexed.at = Some(n);
        let _ = self.send(&mut indexed);
    }

    /// Sends what the index has in memory to the kept one when it is much. Nobody waits for the last that was sent, unless
    /// records come faster than the disk takes them.
    fn send(&self, indexed: &mut Indexed) -> Result<(), LogError> {
        let waiting = indexed.index.waiting();
        match indexed.at {
            Some(at) if waiting >= EPOCH && (!indexed.index.is_moving() || waiting >= MOST_WAITING) => {
                indexed.index.send(self.store.event(at)?.0).map_err(LogError::Index)
            }
            _ => Ok(()),
        }
    }

    /// Moves what the index has in memory to the kept one.
    fn keep(&self, indexed: &mut Indexed) -> Result<(), LogError> {
        indexed.index.finish().map_err(LogError::Index)?;
        match indexed.at {
            Some(at) if indexed.index.waiting() > 0 => indexed.index.keep(&self.store.event(at)?.0).map_err(LogError::Index),
            _ => Ok(()),
        }
    }

    /// About how many bytes of memory the tiles kept between calls may take, 256 MB until this is called. Those used longest ago go first.
    /// The answers are the same with any limit, and a smaller one reads the disk more often. Call it with 0 when the
    /// system is short of memory, and again with the usual number afterwards. A read that needs more tiles takes
    /// them in turn. What it gives back does not count.
    pub fn set_memory(&self, bytes: usize) {
        self.store.set_memory(bytes);
    }

    /// Does a part of what the first read of an entity would otherwise wait for, and says whether more is left. Call it
    /// in the background until it says no: after installing, restoring or pulling, and whenever the app is idle. Saves and
    /// reads go between two calls. What it did is kept, so it may be stopped at any time.
    pub fn warm(&self) -> Result<bool, LogError> {
        let state = self.now()?;
        let mut indexed = lock(&self.index);
        self.keep(&mut indexed)?;
        let to = self.store.last()?.min(self.reached(&mut indexed)? + INDEXED_AT_ONCE);
        self.bring(&state, &mut indexed, to)?;
        self.keep(&mut indexed)?;
        Ok(to < self.store.last()?)
    }

    /// The number of the last write that the index has.
    fn reached(&self, indexed: &mut Indexed) -> Result<u64, LogError> {
        let at = match indexed.at {
            Some(at) => at,
            None => match self.store.number_of(indexed.index.point().map_err(LogError::Index)?.as_deref())? {
                Some(at) => at,
                // It was made from another log, or from a copy of this one that went another way.
                None => {
                    indexed.index.clear().map_err(LogError::Index)?;
                    0
                }
            },
        };
        indexed.at = Some(at);
        Ok(at)
    }

    /// Brings the index up to this write, in memory, so that whoever asks does not wait for the disk.
    fn bring(&self, state: &State, indexed: &mut Indexed, last: u64) -> Result<(), LogError> {
        let at = self.reached(indexed)?;
        for from in (at..last).step_by(INDEXED_AT_ONCE as usize) {
            let to = last.min(from + INDEXED_AT_ONCE);
            let mut keys = BTreeSet::new();
            let mut arrived: Vec<Arrival> = Vec::new();
            let mut brought = Vec::new();
            for n in from + 1..=to {
                let (_, event) = self.store.event(n)?;
                keys.extend(event.keys);
                for part in self.store.brought_by(&event.tiles)? {
                    brought.push((part, n));
                }
                arrived.extend(event.tiles.into_iter().map(|tile| (tile, n)));
            }
            let about = self.about(state, indexed, brought, keys)?;
            // What closed may be in the kept one from before, and goes from there at once.
            let (gone, about): (Vec<About>, Vec<About>) = about.into_iter().partition(|about| state.redacted.contains_key(&about.id));
            if !gone.is_empty() {
                indexed.index.learn(None, &gone, &[]).map_err(LogError::Index)?;
            }
            indexed.index.note(&about, &arrived).map_err(LogError::Index)?;
            indexed.at = Some(to);
            self.send(indexed)?;
        }
        Ok(())
    }

    /// What the index is to hold of the records that these tiles brought, each with the number of its write, and of these others,
    /// as they can be read now. Nothing yet of another that no tile brought so far: the index is told of it when it comes to that write.
    fn about(&self, state: &State, indexed: &Indexed, brought: Vec<(Part, u64)>, mut others: BTreeSet<String>) -> Result<Vec<About>, LogError> {
        let mut here: Vec<(&Record, Option<u64>)> = Vec::new();
        for ((tile, rows), n) in &brought {
            // What a move or a signature closes is told to the index as it closes.
            here.extend(rows.iter().map(|&at| &tile.records[at]).filter(|r| r.concept != KEY_MOVE && r.concept != SIGNATURE).map(|r| (r, Some(*n))));
        }
        if !others.is_empty() {
            for (r, _) in &here {
                others.remove(&r.id);
            }
        }
        // Nothing can be read of what was redacted, so it is not looked for.
        let forget = |id: String, concept: String| About { id, concept, entities: Vec::new(), supersedes: Vec::new(), came: 0 };
        let (gone, others): (BTreeSet<String>, BTreeSet<String>) = others.into_iter().partition(|id| state.redacted.contains_key(id));
        let places = self.store.places(others.iter().map(String::as_str), None)?;
        let tiles: Vec<String> = places.iter().map(|(tile, _)| tile.id.clone()).collect();
        let came = indexed.index.came(&tiles).map_err(LogError::Index)?;
        for ((tile, rows), came) in places.iter().zip(came) {
            here.extend(rows.iter().map(|&at| (&tile.records[at], came)));
        }
        let names: Vec<String> = here.iter().flat_map(|(r, _)| state.places(&r.id)).collect();
        let keys = self.held_keys(&names, here.iter().map(|(r, _)| *r))?;
        let about = |&(r, came): &(&Record, Option<u64>)| {
            if state.redacted.contains_key(&r.id) {
                return forget(r.id.clone(), r.concept.clone());
            }
            let entities = match came {
                None => Vec::new(),
                Some(_) if is_open(&r.concept) => vec![r.entity.clone()],
                Some(_) => {
                    let sealed = || state.places(&r.id).iter().find_map(|step| open_stored(r, keys.get(step)?).ok());
                    let opened = read_stored(r).or_else(sealed);
                    let opened = opened.filter(|_| !state.refused.contains(&r.id));
                    opened.map(|opened| self.content(&r.concept, opened).map_or(UNREAD.to_owned(), |read| read.entity)).into_iter().collect()
                }
            };
            About { id: r.id.clone(), concept: r.concept.clone(), entities, supersedes: replaced_by(r), came: came.unwrap_or(0) }
        };
        let mut out = on_all_cores(&here, about);
        out.extend(gone.into_iter().map(|id| forget(id, String::new())));
        Ok(out)
    }

    // Custody.

    /// Takes in reports of stolen keys, and brings what they say to the keys and the index.
    fn follow_reports(&self, state: &mut State, reports: &[Record]) -> Result<(), LogError> {
        let Some(stolen) = self.door.stolen().filter(|_| !reports.is_empty()) else { return Ok(()) };
        stolen.learn(reports);
        let named = reports.iter().flat_map(|r| &r.refs).map(|x| x.target.as_str());
        let held: Vec<Record> = self.store.held(named)?.into_values().collect();
        self.judge_again(state, &held)
    }

    /// Looks whether a report refuses these, and closes or opens them.
    fn judge_again(&self, state: &mut State, records: &[Record]) -> Result<(), LogError> {
        let Some(stolen) = self.door.stolen() else { return Ok(()) };
        self.forget_values();
        let (mut moved, mut fresh) = (BTreeSet::new(), BTreeSet::new());
        for r in records {
            let now = stolen.settled(r) == Some(Settled::Refused);
            if now == state.refused.contains(&r.id) {
                continue;
            }
            if now {
                state.refused.insert(r.id.clone());
            } else {
                state.refused.remove(&r.id);
            }
            if r.concept == KEY_MOVE {
                moved.insert(moved_record(r)?);
            } else {
                fresh.insert(r.id.clone());
            }
        }
        if !moved.is_empty() {
            lock(&self.noted).learned = true;
            let found = self.custody_of(state, moved.clone())?;
            self.learn(state, &found)?;
            self.follow_keys(state, found)?;
        }
        fresh.extend(moved);
        if !fresh.is_empty() {
            let mut indexed = lock(&self.index);
            let about = self.about(state, &indexed, Vec::new(), fresh)?;
            indexed.index.learn(None, &about, &[]).map_err(LogError::Index)?;
        }
        Ok(())
    }

    /// The owners of these records' keys.
    fn custody_of(&self, state: &State, ids: BTreeSet<String>) -> Result<BTreeMap<String, Custody>, LogError> {
        self.custody(state, self.moves_of(ids.iter())?, &ids)
    }

    /// The moves that name these records.
    fn moves_of<'i>(&self, ids: impl Iterator<Item = &'i String>) -> Result<Vec<Record>, LogError> {
        let named = ids.map(|id| self.store.pointing(id, Some("moves"))).collect::<Result<Vec<_>, _>>()?;
        Ok(self.store.held(named.iter().flatten().map(String::as_str))?.into_values().collect())
    }

    /// The owners of the keys of the records named, by all the moves that name them.
    fn custody(&self, state: &State, moves: Vec<Record>, named: &BTreeSet<String>) -> Result<BTreeMap<String, Custody>, LogError> {
        let mut after: HashMap<String, Vec<(Record, KeyMove)>> = HashMap::new();
        for r in moves.into_iter().filter(|r| r.concept == KEY_MOVE) {
            let step = step_of(&r)?;
            after.entry(step.under.clone()).or_default().push((r, step));
        }
        let mut out = BTreeMap::new();
        for (id, r) in self.store.held(named.iter().map(String::as_str))? {
            let Some(made) = made_name(&r) else { continue };
            let mut steps = vec![Step { step: id.clone(), owner: r.author.clone(), by: r.author, under: None }];
            let (mut tips, mut redactions, mut undecided) = (Vec::new(), Vec::new(), false);
            // A step is reached from the one it follows, so what counts only grows as moves arrive. Two moves
            // under one step are both followed, and one of them to nobody is enough.
            let mut at = 0;
            while at < steps.len() {
                let (step, owner) = (steps[at].step.clone(), steps[at].owner.clone());
                let mut moved_on = false;
                for (m, named) in after.get(&step).into_iter().flatten() {
                    if named.record != id || state.refused.contains(&m.id) {
                        continue;
                    }
                    if !self.door.acts_for(&m.author, &owner) {
                        undecided = true;
                        continue;
                    }
                    moved_on = true;
                    match &named.to {
                        None => redactions.push(m.id.clone()),
                        Some(to) => {
                            steps.push(Step { step: m.id.clone(), owner: to.clone(), by: m.author.clone(), under: Some(step.clone()) })
                        }
                    }
                }
                if !moved_on {
                    tips.push(at);
                }
                at += 1;
            }
            redactions.sort();
            out.insert(id, Custody { made, undecided, steps, tips, redactions });
        }
        Ok(out)
    }

    fn all_of(&self, concept: &str) -> Result<Vec<Record>, LogError> {
        let parts = self.store.parts(Some(&[concept.to_owned()]), None)?;
        Ok(parts.iter().flat_map(|(tile, rows)| rows.iter().map(|&at| tile.records[at].clone())).collect())
    }

    /// Works out who may read what from the whole log, and destroys the keys that nobody may use here any more, those
    /// of earlier too.
    fn finish(&self, state: &mut State) -> Result<(), LogError> {
        // Read first. What is written meanwhile is then looked at twice, and never missed.
        let at = self.store.last()?;
        let recent = self.store.events(at.saturating_sub(MOST_SINCE_A_NOTE), at)?;
        let signatures = self.all_of(SIGNATURE)?;
        let moves = self.all_of(KEY_MOVE)?;
        let named: BTreeSet<String> = moves.iter().map(moved_record).collect::<Result<_, _>>()?;
        let mut now = State { named: named.iter().cloned().collect(), ..State::default() };
        now.signed.extend(signatures.into_iter().filter_map(signed_by));
        recent.into_iter().filter(|event| !event.keys.is_empty()).for_each(|event| now.expect(event.keys));
        now.putting = std::mem::take(&mut state.putting);
        // Before any move counts: one that a report refuses must destroy no key.
        self.follow_reports(&mut now, &self.all_of(STOLEN_KEY)?)?;
        let all = self.custody(&now, moves, &named)?;
        self.learn(&mut now, &all)?;
        *state = now;
        self.follow_keys(state, all)?;
        state.at = at;
        lock(&self.noted).learned = true;
        Ok(())
    }

    /// Goes on from the last note, or does `finish` when there is none that fits this log.
    fn go_on(&self, state: &mut State) -> Result<(), LogError> {
        if let Some((point, at, noted)) = self.last_note()? {
            if self.store.last()? - at <= MOST_SINCE_A_NOTE {
                *state = State { at, ..noted };
                *lock(&self.noted) = Noted { state: Some(point), at, learned: false };
                self.follow_reports(state, &self.all_of(STOLEN_KEY)?)?;
                self.catch_up(state)?;
                // Of one that closed just before, a program that was stopped may have told the index again.
                let mut indexed = lock(&self.index);
                let closed = state.redacted.keys().chain(state.moved.keys()).cloned().collect();
                let about = self.about(state, &indexed, Vec::new(), closed)?;
                indexed.index.learn(None, &about, &[]).map_err(LogError::Index)?;
                return Ok(());
            }
        }
        self.finish(state)?;
        self.note(state, 1);
        Ok(())
    }

    /// The point of the noted state, the write up to which it holds, and the state.
    fn last_note(&self) -> Result<Option<(String, u64, State)>, LogError> {
        let Some((point, state)) = self.vault.note(STATE)?.and_then(|note| State::of_note(&note)) else { return Ok(None) };
        let up_to = self.vault.note(UP_TO)?.and_then(|note| serde_json::from_slice::<(String, String)>(&note).ok());
        // Another program on the same log may have noted a state since, which the other note is not about.
        let up_to = up_to.filter(|(of, _)| *of == point).map(|(_, to)| to);
        // A point that is not in this log's past is from another log, or from before this one was put back as it was.
        for to in up_to.into_iter().chain([point.clone()]) {
            if let Some(at) = self.store.number_of(Some(&to))? {
                return Ok(Some((point, at, state)));
            }
        }
        Ok(None)
    }

    /// Notes the state in the vault once it is this many writes ahead of the last note. All keys that it closes are destroyed by then.
    /// One that fails is made later: without it the next opening takes longer.
    fn note(&self, state: &State, each: u64) {
        let mut noted = lock(&self.noted);
        if state.at < noted.at.saturating_add(each) {
            return;
        }
        let made = || -> Result<Option<String>, LogError> {
            let point = self.store.event(state.at)?.0;
            match &noted.state {
                Some(of) if !noted.learned => self.vault.set_note(UP_TO, json!([of, point]).to_string().as_bytes())?,
                _ => {
                    self.vault.set_note(STATE, &state.note(&point))?;
                    return Ok(Some(point));
                }
            }
            Ok(None)
        };
        if let Ok(made) = made() {
            let of = made.or(noted.state.take());
            *noted = Noted { state: of, at: state.at, learned: false };
        }
    }

    /// Does for what was written since `state` what `finish` does for everything, so that it costs as much as what
    /// is new. When it fails, the next call does the same again.
    fn catch_up(&self, state: &mut State) -> Result<(), LogError> {
        let last = self.store.last()?;
        let (mut came, mut named) = (Vec::new(), Vec::new());
        for (n, event) in (state.at + 1..).zip(self.store.events(state.at, last)?) {
            came.extend(event.tiles);
            if !event.keys.is_empty() {
                named.push((n, event.keys));
            }
        }
        let mut touched = state.undecided.clone();
        let (mut reports, mut late) = (Vec::new(), Vec::new());
        for names in came.chunks(READ_AT_ONCE) {
            for r in self.store.load(names)?.iter().flat_map(|tile| &tile.records) {
                match self.door.stolen() {
                    Some(_) if r.concept == STOLEN_KEY => reports.push(r.clone()),
                    Some(stolen) if stolen.names(&r.id) => late.push(r.clone()),
                    _ => {}
                }
                match r.concept.as_str() {
                    KEY_MOVE => {
                        let id = moved_record(r)?;
                        state.named.insert(id.clone());
                        touched.insert(id);
                    }
                    SIGNATURE => {
                        lock(&self.noted).learned = true;
                        state.signed.extend(signed_by(r.clone()));
                    }
                    // Its move came first.
                    _ if state.named.contains(&r.id) => drop(touched.insert(r.id.clone())),
                    _ => {}
                }
            }
        }
        self.follow_reports(state, &reports)?;
        self.judge_again(state, &late)?;
        if !touched.is_empty() {
            lock(&self.noted).learned = true;
            let found = self.custody_of(state, touched)?;
            self.learn(state, &found)?;
            self.follow_keys(state, found)?;
        }
        // A key that another program got may open what a value went without.
        if !named.is_empty() {
            self.forget_values();
        }
        // Once all is done, since this is done again when it fails.
        for (n, ids) in named {
            lock(&self.noted).learned = true;
            if !state.again.remove(&n) {
                state.expect(ids);
            }
        }
        state.at = last;
        self.note(state, NOTED_EACH);
        Ok(())
    }

    /// Takes in who owns these records' keys. What this key wrote that holds only what changed since one that closes is written whole first.
    fn learn(&self, state: &mut State, found: &BTreeMap<String, Custody>) -> Result<(), LogError> {
        self.forget_values();
        let me = self.signer.as_deref().map(|signer| hex(&signer.author()));
        let is_mine = |c: &Custody| me.as_ref().is_some_and(|me| c.tips.iter().any(|&at| self.door.acts_for(me, &c.steps[at].owner)));
        let goes = |id: &String, c: &Custody| {
            let known = || state.moved.get(id).is_some_and(|steps| *steps == steps_of(c));
            !state.redacted.contains_key(id) && (!c.redactions.is_empty() || (c.steps.len() > 1 && !known() && !is_mine(c)))
        };
        let (going, staying): (Vec<_>, Vec<_>) = found.iter().partition(|(id, c)| goes(id, c));
        staying.into_iter().for_each(|(id, c)| state.learn(id, c));
        if !going.is_empty() {
            // While they can still be read, and when the log is opened nothing says yet under which step. Cut short after this, the
            // next start finds it written.
            for (id, c) in going.iter().filter(|(_, c)| c.steps.len() > 1) {
                state.moved.insert((*id).clone(), c.steps.iter().map(|x| x.step.clone()).collect());
            }
            let (records, about) = self.whole_before(state, &going.iter().map(|(id, _)| (*id).clone()).collect(), true)?;
            if !records.is_empty() {
                let n = self.store.append(&records)?;
                self.wrote(state, n, || about);
            }
        }
        going.into_iter().for_each(|(id, c)| state.learn(id, c));
        Ok(())
    }

    /// Brings the vault to what the state says of these records.
    fn follow_keys(&self, state: &mut State, all: BTreeMap<String, Custody>) -> Result<(), LogError> {
        let moved: Vec<&Custody> = all.iter().filter(|(id, _)| state.moved.contains_key(*id)).map(|(_, c)| c).collect();
        self.carry(state, &moved)?;
        let mut dead = Vec::new();
        for (id, c) in &all {
            let live = state.places(id);
            dead.extend(c.steps.iter().filter(|s| !live.contains(&s.step)).flat_map(|s| [s.step.clone(), waiting(&s.step)]));
            if !live.contains(id) {
                dead.push(c.made.clone());
            }
        }
        // What closed here is forgotten by the index as well, before anybody asks it anything. Opening the log does this
        // for all that ever closed, in case it was cut short.
        let mut closed = all.keys().filter(|id| state.redacted.contains_key(*id) || state.moved.contains_key(*id)).peekable();
        let forgotten = if closed.peek().is_some() {
            let mut indexed = lock(&self.index);
            self.about(state, &indexed, Vec::new(), closed.cloned().collect())
                .and_then(|about| indexed.index.learn(None, &about, &[]).map_err(LogError::Index))
        } else {
            Ok(())
        };
        // After the index, which may leave the clearing of their file to this. An index that fails keeps no key alive.
        if !dead.is_empty() {
            self.vault.destroy(&dead)?;
        }
        forgotten?;
        // Last, so that one stays on the list until its keys are as they should be.
        for (id, c) in all {
            if c.undecided {
                state.undecided.insert(id);
            } else {
                state.undecided.remove(&id);
            }
        }
        Ok(())
    }

    /// Keeps what a move leaves here before the old name of the key is destroyed. An owner who held it goes
    /// on holding it, and whoever moved it away keeps it aside for the new owner.
    fn carry(&self, state: &mut State, moved: &[&Custody]) -> Result<(), LogError> {
        let Some(signer) = &self.signer else { return Ok(()) };
        let me = hex(&signer.author());
        let mut wanted: Vec<(Vec<String>, String)> = Vec::new();
        for Custody { made, steps, tips, .. } in moved {
            // The first step is the record, whose key may have its other name.
            let names = |step: &String| [step.clone()].into_iter().chain((*step == steps[0].step).then(|| made.clone()));
            for tip in tips.iter().map(|&at| &steps[at]) {
                if self.door.acts_for(&me, &tip.owner) {
                    // An owner may have read it under any earlier step.
                    let from = steps.iter().map(|s| &s.step).filter(|s| **s != tip.step).flat_map(names).collect();
                    wanted.push((from, tip.step.clone()));
                } else if tip.by == me {
                    // For another owner only the last one counts.
                    wanted.push((tip.under.iter().flat_map(names).collect(), waiting(&tip.step)));
                }
            }
        }
        let from: BTreeSet<&String> = wanted.iter().flat_map(|(from, _)| from).collect();
        let held = self.vault.get(&from.into_iter().cloned().collect::<Vec<_>>())?;
        let kept: Keys = wanted.into_iter().filter_map(|(from, to)| Some((to, from.iter().find_map(|s| held.get(s))?.clone()))).collect();
        if kept.is_empty() {
            return Ok(());
        }
        let has = |c: &&&Custody| c.tips.iter().map(|&at| &c.steps[at].step).any(|step| kept.contains_key(step) || kept.contains_key(&waiting(step)));
        self.keep_for(state, moved.iter().filter(has).map(|c| c.steps[0].step.clone()).collect(), &kept)
    }
}

/// The log as it stood at a point (`Log::as_of`). Writing to the log and cutting it change nothing here.
pub struct Past<'l> {
    log: &'l Log,
    at: u64,
    /// The tiles that had come by then, once somebody needs them all.
    among: OnceLock<HashSet<String>>,
}

impl Past<'_> {
    fn among(&self) -> Result<&HashSet<String>, LogError> {
        if let Some(among) = self.among.get() {
            return Ok(among);
        }
        let came = self.log.store.came(0, self.at)?.into_iter().collect();
        Ok(self.among.get_or_init(|| came))
    }

    pub fn scan(&self, s: &Scan) -> Result<Vec<Row>, LogError> {
        self.log.rows(&*self.log.now()?, s, Some(self.among()?))
    }

    /// The rows that were the latest at that point. It costs a few looks in the index, and not a pass over the versions.
    pub fn heads(&self, concept: &str, entity: &str) -> Result<Heads, LogError> {
        self.log.heads_in(concept, entity, Some(self), None)
    }

    /// The ids of its records. Two devices are seldom one after the other, so what they held is ordered by
    /// which set contains which (`is_superset`), and never by a number.
    pub fn ids(&self) -> Result<BTreeSet<String>, LogError> {
        let parts = self.log.store.parts(None, Some(self.among()?))?;
        Ok(parts.iter().flat_map(|(tile, rows)| rows.iter().map(|&at| tile.records[at].id.clone())).collect())
    }
}

/// A log as another device sees it (`Log::served`).
pub struct Served<'l>(&'l Log);

impl Source for Served<'_> {
    fn list(&self) -> Result<Vec<String>, String> {
        self.0.store.names().map_err(|e| e.to_string())
    }
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
        self.0.store.bytes(name).map_err(|e| e.to_string())
    }
    fn since(&self, after: Option<&str>, interest: Option<&Interest>) -> Result<Tail, String> {
        let store = &self.0.store;
        let tail = || -> Result<Tail, LogError> {
            // Read before the names, so what comes in between is named twice and not missed.
            let up_to = store.point()?;
            let last = store.number_of(up_to.as_deref())?.ok_or(LogError::Damaged)?;
            let from = if after.is_some() { store.number_of(after)? } else { None };
            let came = from.map(|from| store.came(from, last)).transpose()?;
            let takes = self.0.interest.clone().map_or(Takes::Everything, Takes::Only);
            Ok(Tail { names: store.names_for(interest, came)?, up_to, whole: from.is_none(), takes })
        };
        tail().map_err(|e| e.to_string())
    }
}

/// What a move that was taken says. It was checked when it came.
fn step_of(record: &Record) -> Result<KeyMove, LogError> {
    match crate::signed::kind_of(record) {
        Ok(Kind::Move(step)) => Ok(step),
        Ok(_) => Err(LogError::Record(Error::Refused(Refusal::NotAMove))),
        Err(why) => Err(LogError::Record(Error::Refused(why))),
    }
}

/// The author and the commitment that this signature is for.
fn signed_by(signature: Record) -> Option<(String, String)> {
    Some((signature.author, signature.refs.into_iter().next()?.target))
}

/// Keys that open the record they are held for, by the step they are held under, each with that record.
pub(crate) type Fitting = BTreeMap<String, (String, Key)>;

fn records_in(parts: &[Part]) -> impl Iterator<Item = &Record> {
    parts.iter().flat_map(|(tile, rows)| rows.iter().map(|&at| &tile.records[at]))
}

fn moved_record(record: &Record) -> Result<String, LogError> {
    step_of(record).map(|step| step.record)
}

/// A ref, for a draft.
impl From<(&str, &str)> for Relation {
    fn from((role, target): (&str, &str)) -> Self {
        Relation { role: role.to_owned(), target: target.to_owned() }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicBool;

    use super::*;
    use crate::engine::MemoryEngine;
    use crate::remote::MemoryRemote;
    use crate::signed::MemorySigner;
    use crate::vault::MemoryVault;

    static ADDED: Archetype = Archetype::Of(crate::archetype::Shape::Monoidal);
    static LEAST: Archetype = Archetype::Of(crate::archetype::Shape::Least);

    /// A door that learns, at some time, that everybody acts for `team`.
    struct Learns(Arc<AtomicBool>);
    impl Door for Learns {
        fn may_write(&self, _: &Record) -> Verdict {
            Verdict::Yes
        }
        fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
            Ok(content)
        }
        fn acts_for(&self, who: &str, owner: &str) -> bool {
            who == owner || (owner == "team" && self.0.load(Ordering::Relaxed))
        }
        fn archetype(&self, concept: &str) -> Option<&Archetype> {
            Some(if concept == "note@1" { &ADDED } else { &LEAST })
        }
    }

    /// Whole numbers below a bound, the same for the same seed.
    struct Dice(u64);
    impl Dice {
        fn below(&mut self, n: usize) -> usize {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (self.0 >> 33) as usize % n
        }
    }

    #[test]
    fn a_record_is_ended_only_at_a_request() {
        let door = Box::new(Learns(Arc::default()));
        let parts = Parts {
            engine: Box::new(MemoryEngine::default()),
            vault: Box::new(MemoryVault::default()),
            door,
            signer: Some(Box::new(MemorySigner::from_secret([1; 32]))),
            interest: None,
        };
        let log = Log::open(parts).unwrap();
        let draft = |concept: &str, refs: &[(&str, &str)]| Draft {
            concept: concept.into(),
            stamp: 1,
            entity: "sensor:1".into(),
            refs: refs.iter().map(|&r| r.into()).collect(),
            body: Value::Null,
        };
        let id = log.append(&[draft("reading@1", &[])]).unwrap().remove(0);
        for refs in [vec![("retracts", id.as_str())], vec![("retracts", &id), ("answers", "a"), ("answers", "b")], vec![("retracts", &id), ("retracts", "b"), ("answers", "a")]] {
            let bad = log.append(&[draft("reading@1", &refs)]);
            assert!(matches!(bad, Err(LogError::Refused(_, why)) if why.contains("one request")));
            // The same of one that was sent.
            let mut sent = log.scan(&Scan::default()).unwrap().remove(0).record;
            sent.refs = refs.iter().map(|&r| r.into()).collect();
            assert!(matches!(log.may_write(&sent), Verdict::No(_)));
        }
        log.append(&[draft("reading@1", &[("retracts", &id), ("answers", "one on its way")])]).unwrap();
        log.append(&[draft("grant@1", &[("retracts", &id)])]).unwrap();
        assert_eq!(log.scan(&Scan::default()).unwrap().len(), 3);
    }

    #[test]
    fn what_each_write_brought_adds_up_to_what_the_whole_log_says() {
        let undecided: usize = std::thread::scope(|scope| {
            let work: Vec<_> = (0..8).map(|n| scope.spawn(move || (n * 8..n * 8 + 8).map(one_run).sum::<usize>())).collect();
            work.into_iter().map(|w| w.join().unwrap()).sum()
        });
        assert!(undecided > 0);
    }

    /// Reads by entity against reads that open everything, in the log and in its past.
    fn reads_by_entity_are_those_of_a_whole_pass(log: &Log) {
        let last = log.last().unwrap();
        let mut pasts = vec![log.as_of(log.snapshots().unwrap().get("before").cloned().flatten().as_deref()).unwrap()];
        pasts.extend([last * 2 / 3].into_iter().filter(|n| *n > 0).map(|n| log.as_of(Some(&log.store.event(n).unwrap().0)).unwrap()));
        for (concept, entity) in [("note@1", "a"), ("note@1", "b"), ("other@1", "a"), ("other@1", "b"), ("note@1", "nobody")] {
            // What was kept and carried on is what every record comes to.
            let kept = log.value(concept, entity).unwrap();
            log.forget_values();
            assert_eq!(kept, log.value(concept, entity).unwrap());
            let concepts = Some(vec![concept.to_owned()]);
            let all = Scan { concepts: concepts.clone(), ..Scan::default() };
            let about = Scan { entities: Some(vec![entity.to_owned()]), ..all.clone() };
            let asks = Scan { concepts: Some(vec!["ask@1".to_owned()]), ..Scan::default() };
            // With no memory each tile is read again, one at a time.
            let with = |most: usize| {
                log.set_memory(most);
                let past = pasts.iter().map(|past| past.scan(&all).unwrap()).collect::<Vec<_>>();
                (past, log.scan(&all).unwrap(), log.scan(&about).unwrap(), log.heads(concept, entity).unwrap())
            };
            assert_eq!(with(0), with(usize::MAX));
            let read = pasts.iter().map(|past| (past.scan(&all), past.scan(&about), past.heads(concept, entity), past.scan(&asks)));
            // As of a stamp it is the whole log without what was stamped later, whenever that came.
            let by_then = [7, 20].into_iter().map(|stamp| {
                let scan = |s: &Scan| log.scan(s).map(|rows| rows.into_iter().filter(|r| r.record.stamp <= stamp).collect());
                (scan(&all), scan(&about), log.heads_as_of(concept, entity, stamp), scan(&asks))
            });
            for (all, about, heads, requests) in
                std::iter::once((log.scan(&all), log.scan(&about), log.heads(concept, entity), log.scan(&asks))).chain(read).chain(by_then)
            {
                let (all, about, heads, requests) = (all.unwrap(), about.unwrap(), heads.unwrap(), requests.unwrap());
                let (mine, others): (Vec<Row>, Vec<Row>) =
                    all.into_iter().partition(|r| r.content == Content::Open && r.record.entity == entity);
                assert_eq!(about, mine);
                let names = |rows: &[Row], id: &str| {
                    rows.iter().flat_map(|r| &r.record.refs).any(|x| x.role == SUPERSEDES && x.target == id)
                };
                // Each that ends the record and answers a request which asks for it.
                let ends = |rows: &[Row], old: &Record| {
                    rows.iter().map(|r| &r.record).any(|r| {
                        let has = |role: &str, id: &str| r.refs.iter().any(|x| x.role == role && x.target == id);
                        let asks = |q: &Row| {
                            let asked: BTreeSet<&str> = q.record.refs.iter().filter(|x| x.role == "asks").map(|x| x.target.as_str()).collect();
                            let one = asked == BTreeSet::from([old.id.as_str()]) || (asked == BTreeSet::from(["*"]) && old.stamp <= q.record.stamp);
                            one && (q.content != Content::Open || q.record.entity == entity)
                        };
                        has(RETRACTS, &old.id) && requests.iter().any(|q| has("answers", &q.record.id) && asks(q))
                    })
                };
                let is_version = |r: &Row| r.record.refs.iter().all(|x| x.role != RETRACTS);
                let latest: Vec<Row> =
                    mine.iter().filter(|r| is_version(r) && !names(&mine, &r.record.id) && !ends(&mine, &r.record)).cloned().collect();
                let closed: Vec<Row> = others.into_iter().filter(|r| r.content != Content::Open).collect();
                let doubt = |r: &&Row| names(&closed, &r.record.id) || ends(&closed, &r.record);
                let mut doubted: Vec<String> = latest.iter().filter(doubt).map(|r| r.record.id.clone()).collect();
                doubted.sort();
                assert_eq!(heads, Heads { rows: latest, doubted });
            }
        }
        // It holds nothing of a record that is closed here.
        let index = lock(&log.index);
        for entity in ["a", "b"] {
            let ids = index.index.find(None, entity, None).unwrap();
            let rows = log.scan(&Scan { ids: Some(ids), ..Scan::default() }).unwrap();
            assert!(rows.iter().all(|r| r.content == Content::Open), "{rows:?}");
        }
    }

    /// A log in one process after another: its engine and vault stay, and so does the kept index.
    fn opened(engine: &Arc<MemoryEngine>, vault: &Arc<MemoryVault>, file: &std::path::Path) -> Log {
        let parts = Parts {
            engine: Box::new(engine.clone()),
            vault: Box::new(vault.clone()),
            door: Box::new(Learns(Arc::default())),
            signer: Some(Box::new(MemorySigner::from_secret([1; 32]))),
            interest: None,
        };
        let kept = crate::index::SqlIndex::on(rusqlite::Connection::open(file).unwrap()).unwrap();
        Log::open_with(parts, Box::new(kept)).unwrap()
    }

    #[test]
    fn a_save_tells_the_index_and_closing_keeps_it() {
        let (engine, vault, folder) = (Arc::default(), Arc::default(), tempfile::tempdir().unwrap());
        let file = folder.path().join("index.db");
        let of = |entity: &str, stamp| Draft { concept: "note@1".into(), stamp, entity: entity.into(), refs: vec![], body: json!(stamp) };
        let level = |log: &Log| lock(&log.index).at == Some(log.last().unwrap());
        let kept = |log: &Log| log.store.number_of(lock(&log.index).index.point().unwrap().as_deref()).unwrap();
        let count = |log: &Log, entity: &str| log.heads("note@1", entity).unwrap().rows.len();

        let log = opened(&engine, &vault, &file);
        let ids: Vec<String> = (0..5).flat_map(|n| log.append(&[of("a", n), of("b", n)]).unwrap()).collect();
        // Before anybody read. A redaction reaches what is in memory alone.
        assert!(level(&log));
        assert_eq!((kept(&log), lock(&log.index).index.waiting()), (Some(0), 10));
        log.redact(&ids[..1], 9).unwrap();
        assert!(level(&log));
        assert_eq!(lock(&log.index).index.waiting(), 9);
        assert_eq!((count(&log, "a"), count(&log, "b")), (4, 5));
        drop(log);

        let log = opened(&engine, &vault, &file);
        assert_eq!(kept(&log), Some(6));
        assert_eq!((count(&log, "a"), count(&log, "b")), (4, 5));
        log.append(&[of("a", 6)]).unwrap();
        // The program is killed: what was in memory alone is gone, and the log tells it again.
        std::mem::forget(log);
        let log = opened(&engine, &vault, &file);
        assert_eq!((kept(&log), log.last().unwrap()), (Some(6), 7));
        assert!(!log.warm().unwrap());
        assert_eq!((kept(&log), count(&log, "a")), (Some(7), 5));
        // A write with nothing for the index to hold is not read again either.
        log.redact(&ids[2..3], 10).unwrap();
        assert!(!log.warm().unwrap());
        assert_eq!((kept(&log), count(&log, "a")), (Some(8), 4));
        // An epoch ends by itself.
        let many: Vec<Draft> = (0..EPOCH as i64).map(|n| of("c", n)).collect();
        log.append(&many).unwrap();
        assert_eq!(count(&log, "c"), EPOCH);
        lock(&log.index).index.finish().unwrap();
        assert_eq!((kept(&log), lock(&log.index).index.waiting()), (Some(9), 0));
        assert_eq!(count(&log, "c"), EPOCH);
    }

    #[test]
    fn a_key_whose_record_is_redacted_before_it_is_put_away_does_not_come_back() {
        let device = |n: u8| {
            let vault = Arc::new(MemoryVault::default());
            let log = Log::open(Parts {
                engine: Box::new(MemoryEngine::default()),
                vault: Box::new(vault.clone()),
                door: Box::new(Learns(Arc::new(AtomicBool::new(true)))),
                signer: Some(Box::new(MemorySigner::from_secret([n; 32]))),
                interest: None,
            });
            (log.unwrap(), vault)
        };
        let ((old, _), (new, vault)) = (device(1), device(1));
        let drafts: Vec<Draft> = (0..2)
            .map(|n| Draft { concept: "note@1".into(), stamp: n, entity: "a".into(), refs: vec![], body: json!(n) })
            .collect();
        let ids = old.append(&drafts).unwrap();
        let remote = MemoryRemote::default();
        old.push(&remote).unwrap();
        new.pull(&remote, None).unwrap();
        let (mut fitting, refused) = new.fitting(&old.keys(&ids).unwrap()).unwrap();
        assert_eq!((fitting.len(), refused.len()), (2, 0));
        new.redact(&ids[..1], 5).unwrap();
        assert_eq!(new.put_away(&mut fitting).unwrap().len(), 1);
        assert_eq!(vault.get(&ids).unwrap().into_keys().collect::<Vec<_>>(), ids[1..]);
        assert_eq!((fitting.len(), new.put_away(&mut fitting).unwrap().len()), (0, 0));
    }

    /// Reads `odd` bodies only once it has learned to, as a later version of the app would.
    struct Newer(Arc<AtomicBool>);
    impl Door for Newer {
        fn may_write(&self, _: &Record) -> Verdict {
            Verdict::Yes
        }
        fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
            if content.body == json!("odd") && !self.0.load(Ordering::Relaxed) { Err("odd".into()) } else { Ok(content) }
        }
    }

    #[test]
    fn a_version_that_can_be_read_later_takes_its_place_among_the_latest() {
        let device = |n: u8, knows: &Arc<AtomicBool>| {
            let parts = Parts {
                engine: Box::new(MemoryEngine::default()),
                vault: Box::new(MemoryVault::default()),
                door: Box::new(Newer(knows.clone())),
                signer: Some(Box::new(MemorySigner::from_secret([n; 32]))),
                interest: None,
            };
            Log::open_with(parts, Box::new(crate::index::SqlIndex::on(rusqlite::Connection::open_in_memory().unwrap()).unwrap())).unwrap()
        };
        let (new, learned) = (device(1, &Arc::new(AtomicBool::new(true))), Arc::new(AtomicBool::new(false)));
        let old = device(2, &learned);
        let add = |body: &str, over: Option<&String>| {
            let refs = over.map(|id| (SUPERSEDES, id.as_str()).into()).into_iter().collect();
            new.append(&[Draft { concept: "note@1".into(), stamp: 1, entity: "a".into(), refs, body: json!(body) }]).unwrap().remove(0)
        };
        let first = add("odd", None);
        let second = add("plain", Some(&first));
        let third = add("plain", Some(&second));
        let fourth = add("odd", Some(&third));
        let remote = MemoryRemote::default();
        new.push(&remote).unwrap();
        old.pull(&remote, None).unwrap();
        old.accept(&new.keys(&[first, second, third.clone(), fourth.clone()]).unwrap()).unwrap();
        let latest = || old.heads("note@1", "a").unwrap().rows.into_iter().map(|row| row.record.id).collect::<Vec<_>>();
        assert_eq!(latest(), [third]);
        learned.store(true, Ordering::Relaxed);
        assert_eq!(latest(), [fourth]);
    }

    #[test]
    fn the_latest_since_a_write_names_what_changed_and_nothing_else() {
        let log = opened(&Arc::default(), &Arc::default(), &tempfile::tempdir().unwrap().path().join("index.db"));
        let add = |entity: &str, over: &[&String]| {
            let refs = over.iter().map(|id| (SUPERSEDES, id.as_str()).into()).collect();
            log.append(&[Draft { concept: "note@1".into(), stamp: 1, entity: entity.into(), refs, body: json!(1) }]).unwrap().remove(0)
        };
        let shown = |latest: &Latest| -> Vec<(String, Vec<String>)> {
            latest.entities.iter().map(|(entity, heads)| (entity.clone(), heads.rows.iter().map(|r| r.record.id.clone()).collect())).collect()
        };
        let (a, b) = (add("a", &[]), add("b", &[]));
        let first = log.latest_since(0, "note@1").unwrap();
        assert_eq!(shown(&first), [("a".into(), vec![a.clone()]), ("b".into(), vec![b])]);
        assert_eq!(log.latest_since(first.up_to, "note@1").unwrap(), Latest { up_to: first.up_to, entities: BTreeMap::new(), closed: vec![] });
        let over = add("a", &[&a]);
        let second = log.latest_since(first.up_to, "note@1").unwrap();
        assert_eq!(shown(&second), [("a".into(), vec![over.clone()])]);
        assert!(log.latest_since(second.up_to, "other@1").unwrap().entities.is_empty());
        // A redacted version tells of its entity by what it replaced, which is the latest again.
        log.redact(std::slice::from_ref(&over), 2).unwrap();
        let third = log.latest_since(second.up_to, "note@1").unwrap();
        assert_eq!((shown(&third), third.closed), (vec![("a".into(), vec![a])], vec![over]));
        assert_eq!(log.latest_since(third.up_to + 1, "note@1"), Err(LogError::Ahead));
    }

    fn log_of(n: u8) -> Log {
        let parts = Parts {
            engine: Box::new(MemoryEngine::default()),
            vault: Box::new(MemoryVault::default()),
            door: Box::new(Learns(Arc::default())),
            signer: Some(Box::new(MemorySigner::from_secret([n; 32]))),
            interest: None,
        };
        Log::open(parts).unwrap()
    }

    #[test]
    fn a_deletion_about_another_entity_or_at_no_clear_request_changes_nothing() {
        let log = log_of(1);
        let of = |concept: &str, stamp, entity: &str, refs: &[(&str, &str)]| {
            let refs = refs.iter().map(|&r| r.into()).collect();
            log.append(&[Draft { concept: concept.into(), stamp, entity: entity.into(), refs, body: json!(stamp) }]).unwrap().remove(0)
        };
        let latest = |entity: &str| log.heads("note@1", entity).unwrap().rows.into_iter().map(|row| row.record.id).collect::<Vec<_>>();
        let note = of("note@1", 1, "a", &[]);
        let request = of("ask@1", 2, "a", &[("asks", &note)]);
        let both = of("ask@1", 3, "a", &[("asks", &note), ("asks", "*")]);
        let elsewhere = of("ask@1", 4, "b", &[("asks", &note)]);
        let early = of("ask@1", 0, "a", &[("asks", "*")]);
        of("note@1", 5, "b", &[(RETRACTS, &note), ("answers", &request)]);
        of("other@1", 5, "a", &[(RETRACTS, &note), ("answers", &request)]);
        for no in [both, elsewhere, early] {
            of("note@1", 6, "a", &[(RETRACTS, &note), ("answers", &no)]);
        }
        assert_eq!((latest("a"), latest("b")), (vec![note.clone()], vec![]));
        of("note@1", 7, "a", &[(RETRACTS, &note), ("answers", &request)]);
        assert!(latest("a").is_empty());
    }

    #[test]
    fn a_deletion_changes_the_latest_once_its_request_is_there() {
        let (here, there, sent) = (log_of(1), log_of(2), MemoryRemote::default());
        let of = |concept: &str, stamp, refs| Draft { concept: concept.into(), stamp, entity: "a".into(), refs, body: json!(stamp) };
        let ids = |heads: &Heads| heads.rows.iter().map(|row| row.record.id.clone()).collect::<Vec<_>>();
        let note = here.append(&[of("note@1", 1, vec![])]).unwrap().remove(0);
        let request = there.append(&[of("ask@1", 2, vec![("asks", note.as_str()).into()])]).unwrap().remove(0);
        there.push(&sent).unwrap();
        let first = here.latest_since(0, "note@1").unwrap();
        here.append(&[of("note@1", 3, vec![(RETRACTS, note.as_str()).into(), ("answers", request.as_str()).into()])]).unwrap();
        let second = here.latest_since(first.up_to, "note@1").unwrap();
        assert_eq!(ids(&second.entities["a"]), [note.clone()]);
        let before = here.point().unwrap();
        // The request comes last. It is of another concept, and cannot be read here.
        here.pull(&sent, None).unwrap();
        let third = here.latest_since(second.up_to, "note@1").unwrap();
        assert_eq!(third.entities, BTreeMap::from([("a".to_owned(), Heads { rows: vec![], doubted: vec![] })]));
        assert_eq!(ids(&here.as_of(before.as_deref()).unwrap().heads("note@1", "a").unwrap()), [note]);
        assert!(here.latest_since(third.up_to, "note@1").unwrap().entities.is_empty());
    }

    /// Three devices write, move and pull at random. Gives how often a move was held that did not count yet.
    fn one_run(seed: u64) -> usize {
        let mut undecided = 0;
        let mut dice = Dice(seed);
        let device = |n: u8| {
            // One knows it from the start, so that it acts on what the others do not count yet.
            let known = Arc::new(AtomicBool::new(n == 3));
            let vault = Arc::new(MemoryVault::default());
            let signer = MemorySigner::from_secret([n; 32]);
            let name = hex(&signer.author());
            let parts = Parts {
                engine: Box::new(MemoryEngine::default()),
                vault: Box::new(vault.clone()),
                door: Box::new(Learns(known.clone())),
                signer: Some(Box::new(signer)),
                interest: None,
            };
            let sql = || crate::index::SqlIndex::on(rusqlite::Connection::open_in_memory().unwrap()).unwrap();
            let index: Box<dyn Index> = if n == 2 { Box::new(sql()) } else { Box::new(MemoryIndex::default()) };
            (Log::open_with(parts, index).unwrap(), vault, name, known)
        };
        let devices = [device(1), device(2), device(3)];
        // One mailbox for each tile, so that a pull can bring any of them first.
        let mut mail: Vec<MemoryRemote> = Vec::new();
        let mut ids: Vec<String> = Vec::new();
        let mut requests: Vec<String> = Vec::new();
        // The first gives a record to the team, and the third redacts it for the team, which the others cannot tell yet.
        let send = |log: &Log, mail: &mut Vec<MemoryRemote>| {
            let sent = MemoryRemote::default();
            log.push(&sent).unwrap();
            for tile in sent.list().unwrap() {
                let one = MemoryRemote::default();
                one.put(&tile, &sent.get(&tile).unwrap().unwrap()).unwrap();
                mail.push(one);
            }
        };
        let note = |stamp| Draft { concept: "note@1".into(), stamp, entity: "a".into(), refs: vec![], body: json!(stamp) };
        ids.extend(devices[0].0.append(&[note(0)]).unwrap());
        devices[0].0.move_to(&ids, 0, Some("team")).unwrap();
        send(&devices[0].0, &mut mail);
        mail.iter().for_each(|one| drop(devices[2].0.pull(one, None).unwrap()));
        assert_eq!(devices[2].0.redact(&ids, 0).unwrap().moved, ids);
        send(&devices[2].0, &mut mail);
        for stamp in 0..40 {
            if stamp == 12 {
                devices.iter().for_each(|(log, ..)| drop(log.snapshot("before").unwrap()));
            }
            let (log, _, _, known) = &devices[dice.below(3)];
            // The index may be brought up at any time, and answers the same.
            if dice.below(4) == 0 {
                assert!(!log.warm().unwrap());
            }
            match dice.below(8) {
                // A request, and a record that ends another at one of them, held by then or not.
                6 if !ids.is_empty() && ids.len() < 14 => {
                    let one = ids[dice.below(ids.len())].as_str();
                    let refs = vec![("asks", if dice.below(2) == 0 { "*" } else { one }).into()];
                    let entity = ["a", "b"][dice.below(2)].to_owned();
                    let asked = log.append(&[Draft { concept: "ask@1".into(), entity, refs, ..note(stamp) }]).unwrap();
                    requests.extend(asked.iter().cloned());
                    ids.extend(asked);
                }
                7 if !requests.is_empty() && ids.len() < 14 => {
                    let refs = vec![(RETRACTS, ids[dice.below(ids.len())].as_str()).into(), ("answers", requests[dice.below(requests.len())].as_str()).into()];
                    let entity = ["a", "a", "b"][dice.below(3)].to_owned();
                    ids.extend(log.append(&[Draft { entity, refs, ..note(stamp) }]).unwrap());
                }
                0 if ids.len() < 9 => {
                    let entity = ["a", "b"][dice.below(2)].to_owned();
                    let concept = ["note@1", "other@1"][dice.below(2)].to_owned();
                    // Of the same entity or not, held or not.
                    let refs = match ids.len() {
                        n if dice.below(3) > 0 => vec![(SUPERSEDES, ids[dice.below(n)].as_str()).into()],
                        _ => vec![],
                    };
                    ids.extend(log.append(&[Draft { entity, concept, refs, ..note(stamp) }]).unwrap());
                }
                1..=3 if !ids.is_empty() => {
                    let to = [None, Some("team"), Some(devices[dice.below(3)].2.as_str())][dice.below(3)];
                    // Refused when it is not theirs to move, which is as good a step as another.
                    let _ = log.move_to(&[ids[dice.below(ids.len())].clone()], stamp, to);
                }
                4 if stamp > 30 => known.store(true, Ordering::Relaxed),
                _ if !mail.is_empty() => drop(log.pull(&mail[dice.below(mail.len())], None).unwrap()),
                _ => {}
            }
            send(log, &mut mail);
            for (log, vault, _, _) in &devices {
                let mut state = lock(&log.state);
                log.catch_up(&mut state).unwrap();
                undecided += state.undecided.len();
                let records = log.store.held(ids.iter().map(String::as_str)).unwrap();
                let made = |id: &String| records.get(id).and_then(made_name);
                let gone: Vec<String> = state.redacted.keys().chain(state.moved.keys()).filter_map(made).collect();
                assert_eq!(vault.get(&gone).unwrap(), Keys::new());
                let places = ids.iter().chain(&state.named).flat_map(|id| state.places(id));
                let everything: Vec<String> = places.chain(ids.iter().filter_map(made)).collect();
                let keys = vault.get(&everything).unwrap();
                drop(state);
                reads_by_entity_are_those_of_a_whole_pass(log);
                let state = lock(&log.state);
                let mut whole = State::default();
                let learned = lock(&log.noted).learned;
                log.finish(&mut whole).unwrap();
                lock(&log.noted).learned = learned;
                assert_eq!(*state, whole, "seed {seed}, step {stamp}");
                // No step is gone that `closed_steps` leaves out.
                drop(state);
                let steps: Vec<String> = ids.iter().cloned().chain(log.all_of(KEY_MOVE).unwrap().into_iter().map(|r| r.id)).collect();
                let closed = log.closed_steps().unwrap();
                assert!(log.gone(&steps).unwrap().gone.iter().all(|step| closed.contains(step)), "seed {seed}, step {stamp}");
                let state = lock(&log.state);
                // What is noted of it comes back alike, at the state or after writes that taught nothing.
                let each = [1, 3][dice.below(2)];
                log.note(&state, each);
                if let Some((_, at, noted)) = log.last_note().unwrap() {
                    let mut later = State { at, ..noted };
                    log.catch_up(&mut later).unwrap();
                    assert_eq!(later, whole, "seed {seed}, step {stamp}");
                }
                if dice.below(20) == 0 {
                    drop(state);
                    log.settle().unwrap();
                    assert_eq!(log.last_note().unwrap().map(|(_, at, noted)| State { at, ..noted }), (whole.at > 0).then_some(whole));
                }
                assert_eq!(vault.get(&everything).unwrap(), keys);
            }
        }
        undecided
    }
}
