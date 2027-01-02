//! Which records are about an entity. A sealed record hides its entity, so without this a read of one
//! entity opens every record of its concept.
//!
//! An index is made from the log and can be thrown away. What it names is only where to look: the log opens each record
//! and looks for itself, so an index that names too much costs time and changes no answer. It holds entities in the
//! open, so it is this device's alone, and it forgets a record's in the same step as the record's key is destroyed.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use rusqlite::types::{FromSql, FromSqlResult, ToSqlOutput, ValueRef};
use rusqlite::{params_from_iter, Connection, OptionalExtension, ToSql, TransactionBehavior};

use crate::engine::{lock, EngineError};
use crate::sealed::Key;
use crate::sql::{marks, open, unhurried, BATCH, READY};

/// What an index is told of one record, in place of what it was told of it before.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct About {
    pub id: String,
    pub concept: String,
    /// The entities that a read may find it under. With none, nothing of it is kept.
    pub entities: Vec<String>,
    /// The records it says it replaces. Only one of the same concept and entity is replaced by it.
    pub supersedes: Vec<String>,
    /// The number of the write that brought it.
    pub came: u64,
}

/// A tile, and the number of the write that brought it.
pub type Arrival = (String, u64);

/// A store of entities that the log keeps for itself. The error is why the store failed.
pub trait Index: Send {
    /// The point of the log that this was made up to, or `None` when it is empty.
    fn point(&self) -> Result<Option<String>, String>;
    /// Takes in these records, and the point if one is given, all in one step. Safe to repeat. What it forgets is gone from
    /// its store once this returns, or once the vault has destroyed the keys, which the log has it do next.
    fn learn(&mut self, point: Option<&str>, records: &[About], tiles: &[Arrival]) -> Result<(), String>;
    /// The records it has under an entity, of one concept or of all, that had come by the write `at` if one is given.
    fn find(&self, concept: Option<&str>, entity: &str, at: Option<u64>) -> Result<Vec<String>, String>;
    /// The latest of them in one concept: those that no other it has there replaces. It is kept with each write, so it costs
    /// what it gives and not what came before. With `at`, those that were the latest when that write had come.
    fn heads(&self, concept: &str, entity: &str, at: Option<u64>) -> Result<Vec<String>, String>;
    /// Which of these ids a record that it has of this concept and entity replaces, whether or not it has them. With `at`,
    /// only a record that had come by then counts.
    fn replaced(&self, concept: &str, entity: &str, ids: &[String], at: Option<u64>) -> Result<Vec<String>, String>;
    /// The number of the write that brought each of these tiles, or `None` for one it was not told of.
    fn came(&self, tiles: &[String]) -> Result<Vec<Option<u64>>, String>;
    /// Forgets everything, the point too.
    fn clear(&mut self) -> Result<(), String>;
}

/// What is known of one entity in one concept. Both sets that decide the latest grow with what comes, so the order in which
/// records come changes nothing, and what is forgotten is taken out of both.
#[derive(Default)]
struct Versions {
    /// With the number of the write that brought each.
    ids: HashMap<Arc<str>, u64>,
    /// By the record that is replaced, those that replace it.
    replaced: HashMap<Arc<str>, Vec<(Arc<str>, u64)>>,
    /// `ids` less the keys of `replaced`. `None` while nothing is replaced, since all are then.
    heads: Option<HashSet<Arc<str>>>,
}

impl Versions {
    fn add(&mut self, id: &Arc<str>, came: u64, supersedes: &[Arc<str>]) {
        self.ids.insert(id.clone(), came);
        if !supersedes.is_empty() && self.heads.is_none() {
            self.heads = Some(self.ids.keys().cloned().collect());
        }
        let Some(heads) = &mut self.heads else { return };
        for old in supersedes {
            self.replaced.entry(old.clone()).or_default().push((id.clone(), came));
            heads.remove(old);
        }
        if !self.replaced.contains_key(id) {
            heads.insert(id.clone());
        }
    }

    fn remove(&mut self, id: &str, supersedes: &[Arc<str>]) {
        self.ids.remove(id);
        let Some(heads) = &mut self.heads else { return };
        heads.remove(id);
        for old in supersedes {
            let Some(by) = self.replaced.get_mut(old) else { continue };
            by.retain(|(by, _)| **by != *id);
            if by.is_empty() {
                self.replaced.remove(old);
                if self.ids.contains_key(old) {
                    heads.insert(old.clone());
                }
            }
        }
        if self.replaced.is_empty() {
            self.heads = None;
        }
    }

    fn is_replaced(&self, id: &str, at: Option<u64>) -> bool {
        self.replaced.get(id).is_some_and(|by| by.iter().any(|&(_, came)| by_then(came, at)))
    }
}

fn by_then(came: u64, at: Option<u64>) -> bool {
    at.is_none_or(|at| came <= at)
}

/// A tile's name in 16 bytes at most. It is a hash, and no two are met that begin alike for so long. The digits of what this
/// gives are shortened to the same again.
fn short(tile: &str) -> Vec<u8> {
    let name = &tile.as_bytes()[..tile.len().min(32)];
    let byte = |two: &[u8]| (two.len() == 2).then(|| u8::from_str_radix(std::str::from_utf8(two).ok()?, 16).ok()).flatten();
    name.chunks(2).map(byte).collect::<Option<Vec<u8>>>().unwrap_or_else(|| name[..name.len().min(16)].to_vec())
}

/// In memory, and made again whenever the log is opened.
#[derive(Default)]
pub struct MemoryIndex {
    point: Option<String>,
    /// By entity, then by concept.
    of: HashMap<Arc<str>, HashMap<Arc<str>, Versions>>,
    known: HashMap<Arc<str>, Known>,
    tiles: HashMap<Vec<u8>, u64>,
}

/// An `About` that shares its names with the rest of the index. A save waits while it is made.
struct Known {
    concept: Arc<str>,
    entities: Vec<Arc<str>>,
    supersedes: Vec<Arc<str>>,
    came: u64,
}

impl MemoryIndex {
    fn versions(&self, concept: &str, entity: &str) -> Option<&Versions> {
        self.of.get(entity)?.get(concept)
    }

    fn about(&self, id: &str) -> Option<About> {
        let known = self.known.get(id)?;
        let texts = |all: &[Arc<str>]| all.iter().map(|x| x.to_string()).collect();
        Some(About { id: id.to_owned(), concept: known.concept.to_string(), entities: texts(&known.entities), supersedes: texts(&known.supersedes), came: known.came })
    }

    fn all(&self) -> Vec<About> {
        self.known.keys().filter_map(|id| self.about(id)).collect()
    }

    /// Has nothing of this record any more.
    fn forget(&mut self, id: &str) {
        let Some(old) = self.known.remove(id) else { return };
        for entity in &old.entities {
            let Some(by) = self.of.get_mut(entity) else { continue };
            if let Some(versions) = by.get_mut(&old.concept) {
                versions.remove(id, &old.supersedes);
                if versions.ids.is_empty() {
                    by.remove(&old.concept);
                }
            }
            if by.is_empty() {
                self.of.remove(entity);
            }
        }
    }

    fn add(&mut self, about: &About) {
        self.forget(&about.id);
        if about.entities.is_empty() {
            return;
        }
        let id: Arc<str> = about.id.as_str().into();
        let supersedes: Vec<Arc<str>> = about.supersedes.iter().map(|old| old.as_str().into()).collect();
        let mut concept = None;
        let mut entities = Vec::with_capacity(about.entities.len());
        for entity in &about.entities {
            let entity = self.of.get_key_value(entity.as_str()).map_or_else(|| entity.as_str().into(), |(name, _)| name.clone());
            let by = self.of.entry(Arc::clone(&entity)).or_default();
            let name = by.get_key_value(about.concept.as_str()).map_or_else(|| about.concept.as_str().into(), |(name, _)| name.clone());
            by.entry(Arc::clone(&name)).or_default().add(&id, about.came, &supersedes);
            concept = Some(name);
            entities.push(entity);
        }
        if let Some(concept) = concept {
            self.known.insert(id, Known { concept, entities, supersedes, came: about.came });
        }
    }
}

impl Index for MemoryIndex {
    fn point(&self) -> Result<Option<String>, String> {
        Ok(self.point.clone())
    }

    fn learn(&mut self, point: Option<&str>, records: &[About], tiles: &[Arrival]) -> Result<(), String> {
        self.tiles.extend(tiles.iter().map(|(tile, n)| (short(tile), *n)));
        records.iter().for_each(|about| self.add(about));
        if let Some(point) = point {
            self.point = Some(point.to_owned());
        }
        Ok(())
    }

    fn find(&self, concept: Option<&str>, entity: &str, at: Option<u64>) -> Result<Vec<String>, String> {
        let Some(by) = self.of.get(entity) else { return Ok(Vec::new()) };
        let of = |v: &Versions| -> Vec<String> { v.ids.iter().filter(|(_, came)| by_then(**came, at)).map(|(id, _)| id.to_string()).collect() };
        Ok(match concept {
            Some(concept) => by.get(concept).map(of).unwrap_or_default(),
            None => by.values().flat_map(of).collect(),
        })
    }

    /// In the past it looks through the versions it has, which here are in memory.
    fn heads(&self, concept: &str, entity: &str, at: Option<u64>) -> Result<Vec<String>, String> {
        let Some(v) = self.versions(concept, entity) else { return Ok(Vec::new()) };
        Ok(match at {
            None => match &v.heads {
                Some(heads) => heads.iter().map(|id| id.to_string()).collect(),
                None => v.ids.keys().map(|id| id.to_string()).collect(),
            },
            at => v.ids.iter().filter(|(id, came)| by_then(**came, at) && !v.is_replaced(id, at)).map(|(id, _)| id.to_string()).collect(),
        })
    }

    fn replaced(&self, concept: &str, entity: &str, ids: &[String], at: Option<u64>) -> Result<Vec<String>, String> {
        let Some(v) = self.versions(concept, entity) else { return Ok(Vec::new()) };
        Ok(ids.iter().filter(|id| v.is_replaced(id, at)).cloned().collect())
    }

    fn came(&self, tiles: &[String]) -> Result<Vec<Option<u64>>, String> {
        Ok(tiles.iter().map(|tile| self.tiles.get(&short(tile)).copied()).collect())
    }

    fn clear(&mut self) -> Result<(), String> {
        *self = MemoryIndex::default();
        Ok(())
    }
}

/// Records moved to the kept index in one step. Whoever reads waits for one step at most.
const STEP: usize = if cfg!(test) { 16 } else { 64 };
/// Between two steps.
const PAUSE: Duration = Duration::from_millis(1);
/// After a read the next step waits this long, in case more reads come.
const QUIET: Duration = Duration::from_millis(5);
/// Reads that never end hold a step back no longer than this.
const PATIENCE: Duration = Duration::from_millis(50);

/// What the one that moves records is told by the others.
#[derive(Default)]
struct Signs {
    read: Mutex<Option<Instant>>,
    /// Somebody waits for the end, so what is left goes in one step.
    hurry: AtomicBool,
}

impl Signs {
    fn give_way(&self) {
        let start = Instant::now();
        let read = || lock(&self.read).is_some_and(|at| at.elapsed() < QUIET);
        std::thread::sleep(PAUSE);
        while !self.hurry.load(Ordering::Relaxed) && read() && start.elapsed() < PATIENCE {
            std::thread::sleep(PAUSE);
        }
    }
}

/// The index that is kept, under one in memory with what was written here since. A save tells the one in memory
/// and does not wait for the disk. When enough is there it moves to the kept one in the background, and until it has, it is
/// read where it was. After a power cut the kept one is behind, and the log tells it again.
///
/// Locks are taken in one order: what is moving, then the kept one.
pub(crate) struct Layers {
    kept: Arc<Mutex<Box<dyn Index>>>,
    fresh: MemoryIndex,
    moving: Option<Moving>,
    signs: Arc<Signs>,
}

struct Moving {
    /// What has not moved yet. Each step is made with this locked, so nothing forgotten here can move after.
    rest: Arc<Mutex<MemoryIndex>>,
    work: JoinHandle<Result<(), String>>,
}

/// Moves everything to the kept index in steps. It reaches the point with the last one.
fn move_all(rest: &Mutex<MemoryIndex>, kept: &Mutex<Box<dyn Index>>, signs: &Signs, point: &str) -> Result<(), String> {
    // Records of one entity lie together in the kept one, so they go together.
    let mut order: Vec<(Arc<str>, Arc<str>)> =
        lock(rest).known.iter().map(|(id, known)| (known.entities.first().cloned().unwrap_or_default(), id.clone())).collect();
    order.sort_unstable_by(|a, b| b.cmp(a));
    loop {
        {
            let mut rest = lock(rest);
            let step = if signs.hurry.load(Ordering::Relaxed) { usize::MAX } else { STEP };
            let next = order.split_off(order.len().saturating_sub(step));
            // What was forgotten since is not there any more.
            let records: Vec<About> = next.iter().filter_map(|(_, id)| rest.about(id)).collect();
            let names: Vec<Vec<u8>> = rest.tiles.keys().take(step).cloned().collect();
            let tiles: Vec<Arrival> = names.iter().map(|name| (crate::signed::hex(name), rest.tiles[name])).collect();
            let last = order.is_empty() && tiles.len() == rest.tiles.len();
            lock(kept).learn(last.then_some(point), &records, &tiles)?;
            for name in &names {
                rest.tiles.remove(name);
            }
            next.iter().for_each(|(_, id)| rest.forget(id));
            if last {
                return Ok(());
            }
        }
        signs.give_way();
    }
}

impl Layers {
    pub(crate) fn over(kept: Box<dyn Index>) -> Self {
        Layers { kept: Arc::new(Mutex::new(kept)), fresh: MemoryIndex::default(), moving: None, signs: Arc::default() }
    }

    /// Does this with every layer, none of which changes meanwhile.
    fn with<T>(&self, work: impl FnOnce(&[&dyn Index]) -> Result<T, String>) -> Result<T, String> {
        if self.moving.is_some() {
            *lock(&self.signs.read) = Some(Instant::now());
        }
        let rest = self.moving.as_ref().map(|moving| lock(&moving.rest));
        let kept = lock(&self.kept);
        let mut layers: Vec<&dyn Index> = vec![&**kept, &self.fresh];
        if let Some(rest) = &rest {
            layers.push(&**rest);
        }
        work(&layers)
    }

    /// The point that the kept one reaches.
    pub(crate) fn point(&self) -> Result<Option<String>, String> {
        lock(&self.kept).point()
    }

    /// Takes in what was just written, in memory alone.
    pub(crate) fn note(&mut self, records: &[About], tiles: &[Arrival]) -> Result<(), String> {
        self.fresh.learn(None, records, tiles)
    }

    /// How many records, or tiles when those are more, are in memory alone and not on their way. A tile counts too when nothing
    /// in it can be read here.
    pub(crate) fn waiting(&self) -> usize {
        self.fresh.known.len().max(self.fresh.tiles.len())
    }

    /// Whether what was sent on its way is still moving.
    pub(crate) fn is_moving(&self) -> bool {
        self.moving.as_ref().is_some_and(|moving| !moving.work.is_finished())
    }

    /// Waits until nothing is moving. What could not move is in memory again.
    pub(crate) fn finish(&mut self) -> Result<(), String> {
        let Some(Moving { rest, work }) = self.moving.take() else { return Ok(()) };
        self.signs.hurry.store(true, Ordering::Relaxed);
        let done = work.join().unwrap_or_else(|_| Err("the index stopped while it was being kept".into()));
        let rest = std::mem::take(&mut *lock(&rest));
        self.fresh.learn(None, &rest.all(), &[])?;
        self.fresh.tiles.extend(rest.tiles);
        done
    }

    /// Sends what is in memory on its way to the kept one, which reaches this point when all of it is there.
    pub(crate) fn send(&mut self, point: String) -> Result<(), String> {
        self.finish()?;
        let rest = Arc::new(Mutex::new(std::mem::take(&mut self.fresh)));
        self.signs = Arc::default();
        let (from, kept, signs) = (rest.clone(), self.kept.clone(), self.signs.clone());
        match std::thread::Builder::new().name("penlog-index".into()).spawn(move || move_all(&from, &kept, &signs, &point)) {
            Ok(work) => self.moving = Some(Moving { rest, work }),
            // Without threads it stays in memory, and moves when a read or `warm` asks.
            Err(_) => self.fresh = std::mem::take(&mut *lock(&rest)),
        }
        Ok(())
    }

    /// Moves what is in memory to the kept one, which then reaches this point, and waits for it.
    pub(crate) fn keep(&mut self, point: &str) -> Result<(), String> {
        self.finish()?;
        let records = self.fresh.all();
        let tiles: Vec<Arrival> = self.fresh.tiles.iter().map(|(tile, n)| (crate::signed::hex(tile), *n)).collect();
        lock(&self.kept).learn(Some(point), &records, &tiles)?;
        self.fresh = MemoryIndex::default();
        Ok(())
    }

    /// Tells the kept one, and has nothing older of these records in memory.
    pub(crate) fn learn(&mut self, point: Option<&str>, records: &[About], tiles: &[Arrival]) -> Result<(), String> {
        records.iter().for_each(|r| self.fresh.forget(&r.id));
        if let Some(moving) = &self.moving {
            let mut rest = lock(&moving.rest);
            records.iter().for_each(|r| rest.forget(&r.id));
        }
        lock(&self.kept).learn(point, records, tiles)
    }

    /// The same record may be named twice.
    pub(crate) fn find(&self, concept: Option<&str>, entity: &str, at: Option<u64>) -> Result<Vec<String>, String> {
        self.with(|layers| Ok(layers.iter().map(|layer| layer.find(concept, entity, at)).collect::<Result<Vec<_>, _>>()?.concat()))
    }

    /// Any of them may have what replaces a record of another.
    pub(crate) fn heads(&self, concept: &str, entity: &str, at: Option<u64>) -> Result<Vec<String>, String> {
        self.with(|layers| {
            let mut out = Vec::new();
            for (i, of) in layers.iter().enumerate() {
                let mut heads = of.heads(concept, entity, at)?;
                for (_, other) in layers.iter().enumerate().filter(|(j, _)| *j != i) {
                    let replaced = other.replaced(concept, entity, &heads, at)?;
                    heads.retain(|id| !replaced.contains(id));
                }
                out.append(&mut heads);
            }
            Ok(out)
        })
    }

    pub(crate) fn replaced(&self, concept: &str, entity: &str, ids: &[String], at: Option<u64>) -> Result<Vec<String>, String> {
        self.with(|layers| Ok(layers.iter().map(|layer| layer.replaced(concept, entity, ids, at)).collect::<Result<Vec<_>, _>>()?.concat()))
    }

    pub(crate) fn came(&self, tiles: &[String]) -> Result<Vec<Option<u64>>, String> {
        self.with(|layers| {
            let mut out = vec![None; tiles.len()];
            for layer in layers {
                out.iter_mut().zip(layer.came(tiles)?).for_each(|(out, came)| *out = out.or(came));
            }
            Ok(out)
        })
    }

    pub(crate) fn clear(&mut self) -> Result<(), String> {
        let _ = self.finish();
        self.fresh.clear()?;
        lock(&self.kept).clear()
    }
}

/// In SQLite, so that opening the log does not make it again. What it forgets is overwritten in the file.
pub struct SqlIndex {
    file: Arc<Mutex<Connection>>,
    /// Whether a vault has the file too, and empties the write-ahead file whenever it destroys a key.
    with_vault: bool,
}

fn why(e: rusqlite::Error) -> String {
    e.to_string()
}

impl SqlIndex {
    /// In an SQLCipher file of its own, made if there is none. The file can be deleted while the log is closed. An index in
    /// the vault's file is quicker to redact (`SqlVault::index`).
    pub fn open(path: &Path, key: &Key) -> Result<Self, EngineError> {
        Self::on(open(path, key)?)
    }

    /// On a connection that the index then has to itself. Whether its file is encrypted is the caller's to see to.
    pub fn on(connection: Connection) -> Result<Self, EngineError> {
        let ready = connection.execute_batch(&format!("{READY} pragma secure_delete = on;"));
        ready.map_err(|e| EngineError::Failed(e.to_string()))?;
        Self::made(Arc::new(Mutex::new(connection)), false)
    }

    pub(crate) fn beside(vault: Arc<Mutex<Connection>>) -> Result<Self, EngineError> {
        Self::made(vault, true)
    }

    fn made(file: Arc<Mutex<Connection>>, with_vault: bool) -> Result<Self, EngineError> {
        // An index in the form before it had `heads` is made again.
        let tables = "drop table if exists point; drop table if exists about;
             create table if not exists reached (one integer primary key check (one = 1), point text not null);
             create table if not exists thing (n integer primary key, entity text not null, concept text not null, unique (entity, concept));
             create table if not exists version (
               thing integer not null, id blob not null, came integer not null, until integer, node integer, primary key (thing, id)
             ) without rowid;
             create index if not exists version_id on version (id);
             create index if not exists version_now on version (thing, came) where until is null;
             create index if not exists version_came on version (thing, node, came) where node is not null;
             create index if not exists version_until on version (thing, node, until) where node is not null;
             create table if not exists replaced (
               thing integer not null, id blob not null, by_id blob not null, came integer not null, primary key (thing, id, by_id)
             ) without rowid;
             create index if not exists replaced_by on replaced (by_id);
             create table if not exists arrived (tile blob primary key, came integer not null) without rowid;";
        lock(&file).execute_batch(tables).map_err(|e| EngineError::Failed(e.to_string()))?;
        Ok(SqlIndex { file, with_vault })
    }
}

/// A version was among the latest from the write that brought it until the first that brought one replacing it. Each such span
/// is kept under one number inside it, the one with the most zeros at its end in binary. The spans over a write are
/// then under few numbers, one for each binary digit, however many versions there are and in whatever order they came
/// (the relational interval tree of Kriegel, Pötke and Seidl, 2000).
fn node_of(came: i64, until: i64) -> Option<i64> {
    let last = until - 1;
    (came >= 1 && came <= last).then(|| last & (-1 << (((came - 1) ^ last).ilog2())))
}

/// Works out again until when a version was among the latest. Nothing happens for one that is not held.
fn settle(file: &Connection, thing: i64, id: &Id) -> rusqlite::Result<()> {
    let text = "select came, until, (select min(r.came) from replaced as r where r.thing = v.thing and r.id = v.id) from version as v where thing = ?1 and id = ?2";
    let found: Option<(i64, Option<i64>, Option<i64>)> =
        file.prepare_cached(text)?.query_row((thing, id), |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).optional()?;
    let Some((came, _, until)) = found.filter(|(_, was, until)| was != until) else { return Ok(()) };
    let node = until.and_then(|until| node_of(came, until));
    file.prepare_cached("update version set until = ?3, node = ?4 where thing = ?1 and id = ?2")?.execute((thing, id, until, node)).map(drop)
}

/// A record's id as the file has it. A hash takes half the room as bytes, and there are four of each in the file.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
enum Id {
    Hash(Vec<u8>),
    Text(String),
}

impl Id {
    fn of(id: &str) -> Id {
        let digit = |c: u8| matches!(c, b'0'..=b'9' | b'a'..=b'f');
        let bytes = || id.as_bytes().chunks(2).map(|two| u8::from_str_radix(std::str::from_utf8(two).ok()?, 16).ok()).collect();
        let hash = (id.len() == 64 && id.bytes().all(digit)).then(bytes).flatten();
        hash.map_or_else(|| Id::Text(id.to_owned()), Id::Hash)
    }

    fn name(self) -> String {
        match self {
            Id::Hash(bytes) => crate::signed::hex(&bytes),
            Id::Text(text) => text,
        }
    }
}

impl ToSql for Id {
    fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> {
        match self {
            Id::Hash(bytes) => bytes.to_sql(),
            Id::Text(text) => text.to_sql(),
        }
    }
}

impl FromSql for Id {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        match value {
            ValueRef::Blob(bytes) => Ok(Id::Hash(bytes.to_vec())),
            other => String::column_result(other).map(Id::Text),
        }
    }
}

/// The number that an entity has in one concept, if it has one.
fn thing(file: &Connection, concept: &str, entity: &str) -> rusqlite::Result<Option<i64>> {
    file.prepare_cached("select n from thing where entity = ?1 and concept = ?2")?.query_row((entity, concept), |row| row.get(0)).optional()
}

/// A number as SQLite takes it. No log has so many writes that one is cut short.
fn number(n: u64) -> i64 {
    i64::try_from(n).unwrap_or(i64::MAX)
}

/// Takes what was deleted out of the write-ahead file too.
pub(crate) fn overwrite(connection: &Connection) -> Result<(), String> {
    let busy: i64 = connection.query_row("pragma wal_checkpoint(truncate)", [], |row| row.get(0)).map_err(why)?;
    if busy == 0 {
        Ok(())
    } else {
        Err("what it forgot is still in its old pages, which another reader holds".into())
    }
}

impl Index for SqlIndex {
    fn point(&self) -> Result<Option<String>, String> {
        lock(&self.file).query_row("select point from reached", [], |row| row.get(0)).optional().map_err(why)
    }

    fn learn(&mut self, point: Option<&str>, records: &[About], tiles: &[Arrival]) -> Result<(), String> {
        let mut file = lock(&self.file);
        // A power cut may take the last steps back, and never a part of one. The log then tells it those again.
        let learn = |file: &mut Connection| {
            let work = file.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let mut forgot = 0;
            let mut ids: Vec<Id> = records.iter().map(|r| Id::of(&r.id)).collect();
            ids.sort_unstable();
            let mut left: BTreeSet<i64> = BTreeSet::new();
            for some in ids.chunks(BATCH) {
                let these = marks(some.len(), "?");
                let text = format!("delete from version where id in ({these}) returning thing");
                let from = work.prepare_cached(&text)?.query_map(params_from_iter(some), |row| row.get(0))?.collect::<rusqlite::Result<Vec<i64>>>()?;
                forgot += from.len();
                left.extend(from);
                // What only these replaced is among the latest again.
                let text = format!("delete from replaced where by_id in ({these}) returning thing, id");
                let freed: Vec<(i64, Id)> =
                    work.prepare_cached(&text)?.query_map(params_from_iter(some), |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<Result<_, _>>()?;
                for (thing, id) in freed {
                    settle(&work, thing, &id)?;
                }
            }
            let mut things: BTreeMap<(&str, &str), i64> = BTreeMap::new();
            let mut rows: Vec<(i64, Id, i64)> = Vec::with_capacity(records.len());
            let mut replaced: Vec<(i64, Id, Id, i64)> = Vec::new();
            for r in records {
                for entity in &r.entities {
                    let of = match things.get(&(entity.as_str(), r.concept.as_str())) {
                        Some(n) => *n,
                        None => {
                            let n = match thing(&work, &r.concept, entity)? {
                                Some(n) => n,
                                None => {
                                    work.prepare_cached("insert into thing (entity, concept) values (?1, ?2)")?.execute((entity, &r.concept))?;
                                    work.last_insert_rowid()
                                }
                            };
                            things.insert((entity, &r.concept), n);
                            n
                        }
                    };
                    rows.push((of, Id::of(&r.id), number(r.came)));
                    replaced.extend(r.supersedes.iter().map(|old| (of, Id::of(old), Id::of(&r.id), number(r.came))));
                }
            }
            rows.sort_unstable();
            replaced.sort_unstable();
            for (thing, id, came) in &rows {
                work.prepare_cached("insert or ignore into version (thing, id, came) values (?1, ?2, ?3)")?.execute((thing, id, came))?;
            }
            for (thing, id, by, came) in &replaced {
                work.prepare_cached("insert or ignore into replaced (thing, id, by_id, came) values (?1, ?2, ?3, ?4)")?.execute((thing, id, by, came))?;
            }
            for (thing, id, ..) in &replaced {
                settle(&work, *thing, id)?;
            }
            for (thing, id, _) in &rows {
                settle(&work, *thing, id)?;
            }
            // An entity's name goes with the last record about it.
            for thing in left {
                work.prepare_cached("delete from thing where n = ?1 and not exists (select 1 from version where thing = ?1)")?.execute([thing])?;
            }
            for (tile, n) in tiles {
                work.prepare_cached("insert or ignore into arrived (tile, came) values (?1, ?2)")?.execute((short(tile), number(*n)))?;
            }
            if let Some(point) = point {
                work.execute("insert or replace into reached (one, point) values (1, ?1)", [point])?;
            }
            work.commit()?;
            Ok(forgot)
        };
        let forgot = unhurried(&mut file, learn).map_err(why)?;
        if forgot > 0 && !self.with_vault {
            overwrite(&file)?;
        }
        Ok(())
    }

    fn find(&self, concept: Option<&str>, entity: &str, at: Option<u64>) -> Result<Vec<String>, String> {
        let file = lock(&self.file);
        let read = || -> rusqlite::Result<Vec<String>> {
            let text = "select v.id from thing as t join version as v on v.thing = t.n where t.entity = ?1 and (?2 is null or t.concept = ?2) and v.came <= ?3";
            let mut statement = file.prepare_cached(text)?;
            let ids = statement.query_map((entity, concept, at.map_or(i64::MAX, number)), |row| row.get::<_, Id>(0).map(Id::name))?;
            ids.collect()
        };
        read().map_err(why)
    }

    fn heads(&self, concept: &str, entity: &str, at: Option<u64>) -> Result<Vec<String>, String> {
        let file = lock(&self.file);
        let read = || -> rusqlite::Result<Vec<String>> {
            let Some(thing) = thing(&file, concept, entity)? else { return Ok(Vec::new()) };
            let mut out = Vec::new();
            let mut take = |text: &str, given: &[i64]| -> rusqlite::Result<()> {
                let mut statement = file.prepare_cached(text)?;
                for id in statement.query_map(params_from_iter(given), |row| row.get::<_, Id>(0))? {
                    out.push(id?.name());
                }
                Ok(())
            };
            take("select id from version where thing = ?1 and until is null and came <= ?2", &[thing, at.map_or(i64::MAX, number)])?;
            let Some(at) = at.map(number).filter(|at| *at > 0) else { return Ok(out) };
            let top = "select max(node) from version where thing = ?1 and node is not null";
            let top: Option<i64> = file.prepare_cached(top)?.query_row([thing], |row| row.get(0))?;
            // The numbers under which a span over this write can be.
            for digit in at.trailing_zeros()..i64::BITS - 1 {
                let node = ((at >> digit) | 1) << digit;
                if node > top.unwrap_or(0) && node > at {
                    break;
                }
                let text = if node > at {
                    "select id from version where thing = ?1 and node = ?2 and came <= ?3"
                } else {
                    "select id from version where thing = ?1 and node = ?2 and until > ?3"
                };
                take(text, &[thing, node, at])?;
            }
            Ok(out)
        };
        read().map_err(why)
    }

    fn replaced(&self, concept: &str, entity: &str, ids: &[String], at: Option<u64>) -> Result<Vec<String>, String> {
        let file = lock(&self.file);
        let at = at.map_or(i64::MAX, number);
        let read = || -> rusqlite::Result<Vec<String>> {
            if ids.is_empty() {
                return Ok(Vec::new());
            }
            let Some(thing) = thing(&file, concept, entity)? else { return Ok(Vec::new()) };
            // Most things never had another version, and one look says so for all of these.
            if !file.prepare_cached("select 1 from replaced where thing = ?1 limit 1")?.exists([thing])? {
                return Ok(Vec::new());
            }
            let mut statement = file.prepare_cached("select 1 from replaced where thing = ?1 and id = ?2 and came <= ?3")?;
            let mut out = Vec::new();
            for id in ids {
                if statement.exists((thing, Id::of(id), at))? {
                    out.push(id.clone());
                }
            }
            Ok(out)
        };
        read().map_err(why)
    }

    fn came(&self, tiles: &[String]) -> Result<Vec<Option<u64>>, String> {
        let file = lock(&self.file);
        let read = || -> rusqlite::Result<Vec<Option<u64>>> {
            let mut statement = file.prepare_cached("select came from arrived where tile = ?1")?;
            tiles.iter().map(|tile| statement.query_row([short(tile)], |row| row.get::<_, i64>(0)).optional().map(|n| n.map(|n| n as u64))).collect()
        };
        read().map_err(why)
    }

    fn clear(&mut self) -> Result<(), String> {
        let file = lock(&self.file);
        file.execute_batch("begin; delete from version; delete from replaced; delete from thing; delete from arrived; delete from reached; commit;").map_err(why)?;
        overwrite(&file)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_id_comes_back_as_it_was() {
        for id in ["", "a", "e7", &"ab".repeat(32), &"AB".repeat(32), &"é".repeat(32), &"g".repeat(64)] {
            assert_eq!(Id::of(id).name(), id);
        }
    }

    /// Everything that can be asked is answered as by one index that was told the same at once.
    #[test]
    fn what_is_moving_is_read_as_if_it_had_moved_and_forgotten_for_good() {
        let file = Connection::open_in_memory().unwrap();
        let mut layers = Layers::over(Box::new(SqlIndex::on(file).unwrap()));
        let mut whole = MemoryIndex::default();
        let mut seed = 7u64;
        let mut below = |n: u64| {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 33) % n
        };
        let id = |n: u64| format!("{n:032x}{n:032x}");
        let mut caught = 0;
        for n in 1..=1500u64 {
            // Some come before what they replace.
            let supersedes = (0..below(3)).map(|_| id((n + 3).saturating_sub(below(12)))).filter(|old| *old != id(n)).collect();
            let about = About { id: id(n), concept: "note@1".into(), entities: vec![format!("e{}", below(20))], supersedes, came: n };
            let tiles = [(id(n + 1_000_000), n)];
            layers.note(std::slice::from_ref(&about), &tiles).unwrap();
            whole.learn(None, &[about], &tiles).unwrap();
            if below(10) == 0 {
                let gone = [About { id: id(1 + below(n)), concept: String::new(), entities: vec![], supersedes: vec![], came: 0 }];
                layers.learn(None, &gone, &[]).unwrap();
                whole.learn(None, &gone, &[]).unwrap();
            }
            if below(200) == 0 {
                layers.send(n.to_string()).unwrap();
            }
            caught += usize::from(layers.is_moving());
            let (entity, at) = (format!("e{}", below(20)), [None, Some(below(n + 2))][below(2) as usize]);
            let sorted = |ids: Result<Vec<String>, String>| ids.unwrap().into_iter().collect::<BTreeSet<_>>();
            assert_eq!(sorted(layers.heads("note@1", &entity, at)), sorted(whole.heads("note@1", &entity, at)));
            assert_eq!(sorted(layers.find(None, &entity, at)), sorted(whole.find(None, &entity, at)));
            let tile = [id(1_000_001 + below(n + 1))];
            assert_eq!(layers.came(&tile).unwrap(), whole.came(&tile).unwrap());
        }
        assert!(caught > 100, "{caught}");
        layers.keep("end").unwrap();
        assert_eq!((layers.point().unwrap().as_deref(), layers.waiting(), layers.is_moving()), (Some("end"), 0, false));
        let kept = lock(&layers.kept);
        for entity in (0..20).map(|n| format!("e{n}")) {
            assert_eq!(kept.find(None, &entity, None).unwrap().into_iter().collect::<BTreeSet<_>>(), whole.find(None, &entity, None).unwrap().into_iter().collect());
        }
    }

    /// Fails while it is told to.
    struct Failing(SqlIndex, Arc<AtomicBool>);
    impl Index for Failing {
        fn point(&self) -> Result<Option<String>, String> {
            self.0.point()
        }
        fn learn(&mut self, point: Option<&str>, records: &[About], tiles: &[Arrival]) -> Result<(), String> {
            if self.1.load(Ordering::Relaxed) { Err("no disk".into()) } else { self.0.learn(point, records, tiles) }
        }
        fn find(&self, concept: Option<&str>, entity: &str, at: Option<u64>) -> Result<Vec<String>, String> {
            self.0.find(concept, entity, at)
        }
        fn heads(&self, concept: &str, entity: &str, at: Option<u64>) -> Result<Vec<String>, String> {
            self.0.heads(concept, entity, at)
        }
        fn replaced(&self, concept: &str, entity: &str, ids: &[String], at: Option<u64>) -> Result<Vec<String>, String> {
            self.0.replaced(concept, entity, ids, at)
        }
        fn came(&self, tiles: &[String]) -> Result<Vec<Option<u64>>, String> {
            self.0.came(tiles)
        }
        fn clear(&mut self) -> Result<(), String> {
            self.0.clear()
        }
    }

    #[test]
    fn what_could_not_move_stays_in_memory_and_moves_later() {
        let fails = Arc::new(AtomicBool::new(true));
        let mut layers = Layers::over(Box::new(Failing(SqlIndex::on(Connection::open_in_memory().unwrap()).unwrap(), fails.clone())));
        let about = About { id: "a".into(), concept: "note@1".into(), entities: vec!["e".into()], supersedes: vec![], came: 1 };
        layers.note(&[about], &[("t".into(), 1)]).unwrap();
        layers.send("one".into()).unwrap();
        assert_eq!(layers.heads("note@1", "e", None).unwrap(), ["a"]);
        assert_eq!(layers.finish(), Err("no disk".into()));
        assert_eq!((layers.waiting(), layers.point().unwrap()), (1, None));
        assert_eq!((layers.heads("note@1", "e", None).unwrap(), layers.came(&["t".into()]).unwrap()), (vec!["a".to_owned()], vec![Some(1)]));
        fails.store(false, Ordering::Relaxed);
        layers.keep("one").unwrap();
        assert_eq!((layers.waiting(), layers.point().unwrap().as_deref()), (0, Some("one")));
    }

    #[test]
    fn a_span_over_a_write_is_under_one_of_the_numbers_looked_at() {
        for came in 1..40i64 {
            for until in came + 1..41 {
                let node = node_of(came, until).unwrap();
                assert!(came <= node && node < until);
                for at in 1..41i64 {
                    let looked = (at.trailing_zeros()..63).any(|digit| ((at >> digit) | 1) << digit == node);
                    assert!(looked || at < came || at >= until, "{came} {until} {at}");
                }
            }
            assert_eq!(node_of(came, came), None);
        }
    }
}
