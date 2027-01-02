//! Records in an engine: which tile holds each, what points at what, and the number of each write. The keys
//! are those of `@cosys/penlog`'s `Log`. Nothing is judged in this file;
//! `Log` does that before anything reaches it.

use std::cell::Cell;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};

use crate::engine::{lock, Engine, EngineError, Entry};
use crate::interest::Interest;
use crate::json::canonical_json;
use crate::log::LogError;
use crate::record::Record;
use crate::sealed::Key;
use crate::tile::{size_in, Tile};

/// A tile holds at most this many records, and about this much text.
const MOST_RECORDS: usize = 4096;
pub(crate) const MOST_BYTES: usize = 1 << 20;
/// How much memory the tiles kept at hand may take, unless the program says otherwise.
const CACHE: usize = 256 << 20;
/// About how much more a tile takes in memory than its bytes, where its records are small.
const IN_MEMORY: usize = 6;
/// Times a write is done again when another program on the same store wrote first.
const TRIES: usize = 5;
/// Numbered writes read at once.
const READ: u64 = 500;

/// What one write brought, for whoever follows the log.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Event {
    /// Tiles whose records were not all held before.
    pub(crate) tiles: Vec<String>,
    /// Records that keys came for.
    pub(crate) keys: Vec<String>,
}

/// A write that was made here.
pub(crate) struct Wrote {
    pub(crate) n: u64,
    pub(crate) tiles: Vec<String>,
    /// How many records it brought.
    pub(crate) records: usize,
}

/// What this device worked out about a tile. Never taken from a remote.
struct Meta {
    count: usize,
    size: usize,
    /// Rows whose record another tile already gave.
    repeats: HashSet<usize>,
    /// The tiles a cut made this one from.
    from: Vec<String>,
}

/// Some rows of a tile.
pub(crate) type Part = (Arc<Tile>, Vec<usize>);

pub(crate) struct Store {
    engine: Box<dyn Engine>,
    tiles: Mutex<Cache>,
    writing: Mutex<()>,
    /// A number known to be written, from which the last one is looked for.
    known: AtomicU64,
}

/// The tiles that had come by a point in the past, or `None` to read the log as it is now.
pub(crate) type Among<'a> = Option<&'a HashSet<String>>;

pub(crate) fn same(a: &Record, b: &Record) -> bool {
    // A number may come back from JSON as another kind of number, so the text is what is compared.
    a.id == b.id && canonical_json(&a.to_json()) == canonical_json(&b.to_json())
}

impl Store {
    pub(crate) fn new(engine: Box<dyn Engine>) -> Self {
        Store { engine, tiles: Mutex::new(Cache::default()), writing: Mutex::new(()), known: AtomicU64::new(0) }
    }

    /// How much memory the tiles kept at hand may take from now on.
    pub(crate) fn set_memory(&self, most: usize) {
        let mut cache = lock(&self.tiles);
        cache.most = most;
        cache.trim(0);
    }

    // Writing.

    /// Keeps tiles at hand that were just written, since what was written is soon read.
    fn remember(&self, tiles: impl Iterator<Item = Tile>) {
        let mut cache = lock(&self.tiles);
        tiles.for_each(|tile| cache.put(Arc::new(tile)));
    }

    /// Adds records, all or none, and says what was written. One already held is a no-op.
    pub(crate) fn append(&self, records: &[Record]) -> Result<Option<Wrote>, LogError> {
        self.exclusive(|| {
            let mut fresh: BTreeMap<&str, &Record> = BTreeMap::new();
            let held = self.held(records.iter().map(|r| r.id.as_str()))?;
            for r in records {
                match held.get(&r.id).or(fresh.get(r.id.as_str()).copied()) {
                    Some(have) if !same(have, r) => return Err(LogError::Conflict(r.id.clone())),
                    Some(_) => {}
                    None => drop(fresh.insert(&r.id, r)),
                }
            }
            let mut by_concept: BTreeMap<&str, Vec<Record>> = BTreeMap::new();
            for r in fresh.into_values() {
                by_concept.entry(&r.concept).or_default().push(r.clone());
            }
            let tiles: Vec<Tile> =
                by_concept.into_values().map(pack).collect::<Result<Vec<_>, _>>()?.into_iter().flatten().collect();
            let mut entries: Vec<Entry> = tiles.iter().flat_map(|tile| entries_of(tile, &HashSet::new())).collect();
            let names: Vec<String> = tiles.iter().map(|tile| tile.id.clone()).collect();
            if names.is_empty() {
                return Ok(None);
            }
            let n = self.last()? + 1;
            let brought = tiles.iter().map(|tile| tile.records.len()).sum();
            entries.push(self.numbered(n, "tiles", names.clone())?);
            self.engine.write(&entries)?;
            self.remember(tiles.into_iter());
            Ok(Some(Wrote { n, tiles: names, records: brought }))
        })
    }

    /// Takes tiles that `Log` has judged, in one write, since each write waits for the disk. Gives for each
    /// how many of its records were not held before, or the record that is held as another.
    pub(crate) fn take(&self, tiles: &[(String, Tile)], held: HashMap<String, Record>) -> Result<Vec<Result<usize, LogError>>, LogError> {
        // Good for the first try: a record that another program wrote since makes the engine refuse the write.
        let held = Cell::new(Some(held));
        self.exclusive(|| {
            let marks: Vec<String> = tiles.iter().map(|(_, tile)| key(&["x", &tile.id])).collect();
            let seen = self.engine.read(&marks)?;
            let mut held = match held.take() {
                Some(held) => held,
                None => self.held(tiles.iter().flat_map(|(_, t)| &t.records).map(|r| r.id.as_str()))?,
            };
            let mut written = HashSet::new();
            let mut entries: Vec<Entry> = Vec::new();
            let mut names = Vec::new();
            let mut out = Vec::new();
            for (((name, tile), mark), seen) in tiles.iter().zip(marks).zip(seen) {
                let mut repeats = HashSet::new();
                let mut other = None;
                for (at, r) in tile.records.iter().enumerate() {
                    match held.get(&r.id) {
                        Some(have) if !same(have, r) => other = other.or(Some(r.id.clone())),
                        Some(_) => drop(repeats.insert(at)),
                        None => {}
                    }
                }
                if let Some(id) = other {
                    out.push(Err(LogError::Conflict(id)));
                    continue;
                }
                if *name != tile.id {
                    entries.push((key(&["x", name]), Vec::new()));
                }
                let fresh = tile.records.len() - repeats.len();
                if fresh > 0 {
                    entries.extend(entries_of(tile, &repeats));
                    names.push(tile.id.clone());
                    held.extend(tile.records.iter().map(|r| (r.id.clone(), r.clone())));
                    written.insert(&tile.id);
                } else if seen.is_none() && written.insert(&tile.id) {
                    entries.push((mark, Vec::new()));
                }
                out.push(Ok(fresh));
            }
            if !names.is_empty() {
                entries.push(self.numbered(self.last()? + 1, "tiles", names)?);
            }
            if !entries.is_empty() {
                self.engine.write(&entries)?;
            }
            self.remember(tiles.iter().filter(|(_, tile)| written.contains(&tile.id)).map(|(_, tile)| tile.clone()));
            Ok(out)
        })
    }

    /// Notes that keys are coming for these records, or that they came, so that whoever follows the log looks at them again. Gives the
    /// number of the write.
    pub(crate) fn note_keys(&self, records: &[String]) -> Result<u64, LogError> {
        self.exclusive(|| {
            let n = self.last()? + 1;
            self.engine.write(&[self.numbered(n, "keys", records.to_vec())?])?;
            Ok(n)
        })
    }

    /// Packs a concept's small tiles into large ones. The small ones stay, and are no longer read in a scan.
    pub(crate) fn cut(&self, concept: &str) -> Result<(), LogError> {
        self.exclusive(|| {
            let mut small = self.live(Some(&[concept.to_owned()]), None)?;
            small.retain(|(_, m)| m.count < MOST_RECORDS / 2 && m.size < MOST_BYTES / 2);
            let records = self.open(&small)?.iter().flat_map(|(t, rows)| rows.iter().map(|&at| t.records[at].clone())).collect();
            let tiles = pack(records)?;
            if small.len() < 2 || tiles.len() >= small.len() {
                return Ok(());
            }
            let names: Vec<String> = tiles.iter().map(|t| key(&["m", concept, &t.id])).collect();
            if self.engine.read(&names)?.iter().any(Option::is_some) {
                // One of them is here already, with repeats of its own. The next records change what is packed.
                return Ok(());
            }
            let from: Vec<&str> = small.iter().map(|(id, _)| id.as_str()).collect();
            let marks: Vec<String> = tiles.iter().map(|t| key(&["x", &t.id])).collect();
            let mut entries = Vec::new();
            for ((tile, seen), mark) in tiles.iter().zip(self.engine.read(&marks)?).zip(marks) {
                entries.push((key(&["t", &tile.id]), tile.bytes.clone()));
                entries.push((key(&["m", concept, &tile.id]), meta(tile, &HashSet::new(), &from)));
                if seen.is_none() {
                    entries.push((mark, Vec::new()));
                }
            }
            let covers = text(&json!(tiles.iter().map(|t| &t.id).collect::<Vec<_>>()));
            entries.extend(from.iter().map(|id| (key(&["v", concept, id]), covers.clone())));
            Ok(self.engine.write(&entries)?)
        })
    }

    /// One write at a time here. Another program on the same store may still write first, which the engine
    /// refuses: the work is then done again from what is held now.
    fn exclusive<T>(&self, work: impl Fn() -> Result<T, LogError>) -> Result<T, LogError> {
        let _turn = lock(&self.writing);
        let mut last = work();
        for _ in 1..TRIES {
            match last {
                Err(LogError::Engine(EngineError::Held(_))) => last = work(),
                _ => break,
            }
        }
        last
    }

    // Numbers.

    /// The number of the last write, or 0. Numbers have no gaps, so it is found by halving.
    pub(crate) fn last(&self) -> Result<u64, LogError> {
        let holds = |n: u64| -> Result<bool, LogError> { Ok(self.engine.read(&[number(n)])?[0].is_some()) };
        let mut low = self.known.load(Ordering::Relaxed);
        let mut step = 1;
        while holds(low + step)? {
            low += step;
            step *= 2;
        }
        let mut above = low + step;
        while above - low > 1 {
            let middle = low + (above - low) / 2;
            if holds(middle)? {
                low = middle;
            } else {
                above = middle;
            }
        }
        self.known.fetch_max(low, Ordering::Relaxed);
        Ok(low)
    }

    /// The entry that says what a write brings, under its number. Its id tells it from the write of the same number in a
    /// copy of this store that went another way.
    fn numbered(&self, n: u64, what: &str, mut names: Vec<String>) -> Result<Entry, LogError> {
        let id = crate::signed::hex(&Key::random()?.as_bytes()[..16]);
        let mut write = Map::from_iter([("id".to_owned(), Value::from(id))]);
        if n == 1 {
            // A log from before writes had numbers: what it held counts as brought by the first.
            let mut old = Vec::new();
            for (k, v) in self.engine.range("m/")? {
                if read_meta(&v)?.from.is_empty() {
                    old.push(last_of(&k)?);
                }
            }
            if what == "tiles" {
                old.append(&mut names);
                names = old;
            } else if !old.is_empty() {
                write.insert("tiles".into(), old.into());
            }
        }
        write.insert(what.to_owned(), names.into());
        Ok((number(n), text(&Value::Object(write))))
    }

    /// The point a write made, and what it brought.
    pub(crate) fn event(&self, n: u64) -> Result<(String, Event), LogError> {
        let found = self.engine.read(&[number(n)])?.pop().flatten().ok_or(LogError::Damaged)?;
        read_write(n, &found)
    }

    /// The tiles that came in the writes after one number, up to another.
    pub(crate) fn came(&self, after: u64, up_to: u64) -> Result<Vec<String>, LogError> {
        Ok(self.events(after, up_to)?.into_iter().flat_map(|event| event.tiles).collect())
    }

    /// What each write after one number brought, up to another.
    pub(crate) fn events(&self, after: u64, up_to: u64) -> Result<Vec<Event>, LogError> {
        let mut out = Vec::new();
        for from in (after + 1..=up_to).step_by(READ as usize) {
            let numbers: Vec<u64> = (from..=up_to.min(from + READ - 1)).collect();
            let keys: Vec<String> = numbers.iter().map(|&n| number(n)).collect();
            for (n, found) in numbers.into_iter().zip(self.engine.read(&keys)?) {
                out.push(read_write(n, &found.ok_or(LogError::Damaged)?)?.1);
            }
        }
        Ok(out)
    }

    /// The point this log has reached, or `None` when nothing was written yet.
    pub(crate) fn point(&self) -> Result<Option<String>, LogError> {
        match self.last()? {
            0 => Ok(None),
            n => Ok(Some(self.event(n)?.0)),
        }
    }

    /// The number a point stands for, or `None` when it is not in this log's past.
    pub(crate) fn number_of(&self, point: Option<&str>) -> Result<Option<u64>, LogError> {
        let Some(point) = point else { return Ok(Some(0)) };
        let Some(n) = point.split_once('.').and_then(|(n, _)| n.parse::<u64>().ok()).filter(|n| *n > 0) else {
            return Ok(None);
        };
        let Some(found) = self.engine.read(&[number(n)])?.pop().flatten() else { return Ok(None) };
        Ok((read_write(n, &found)?.0 == point).then_some(n))
    }

    pub(crate) fn name_point(&self, name: &str, point: Option<&str>) -> Result<(), LogError> {
        Ok(self.engine.write(&[(key(&["s", name]), text(&json!(point)))])?)
    }

    pub(crate) fn named_points(&self) -> Result<BTreeMap<String, Option<String>>, LogError> {
        let all = self.engine.range("s/")?;
        all.iter().map(|(k, v)| Ok((last_of(k)?, parse(v)?.as_str().map(str::to_owned)))).collect()
    }

    /// The names and bytes that another device asks for.
    pub(crate) fn names(&self) -> Result<Vec<String>, LogError> {
        self.names_among(None)
    }

    pub(crate) fn names_among(&self, among: Among) -> Result<Vec<String>, LogError> {
        Ok(self.live(None, among)?.into_iter().map(|(id, _)| id).collect())
    }

    /// The tiles with something in them that an interest takes, of those given or of all to be read now.
    pub(crate) fn names_for(&self, interest: Option<&Interest>, given: Option<Vec<String>>) -> Result<Vec<String>, LogError> {
        let Some(interest) = interest else { return given.map_or_else(|| self.names(), Ok) };
        if let Some(given) = given {
            let mut out = Vec::new();
            for some in given.chunks(8) {
                out.extend(self.load(some)?.iter().filter(|tile| interest.wants(tile)).map(|tile| tile.id.clone()));
            }
            return Ok(out);
        }
        let concepts: Vec<String> = interest.concepts.iter().cloned().collect();
        let mut out: BTreeSet<String> = self.live(Some(&concepts), None)?.into_iter().map(|(id, _)| id).collect();
        let mut about = Vec::new();
        for target in &interest.targets {
            about.extend(self.pointing(target, None)?);
        }
        out.extend(self.places(about.iter().map(String::as_str), None)?.into_iter().map(|(tile, _)| tile.id.clone()));
        Ok(out.into_iter().collect())
    }

    /// Notes that a tile had nothing for this log, so that a source that is listed whole is not read again.
    pub(crate) fn pass_over(&self, name: &str, interest: &Interest) -> Result<(), LogError> {
        let note = key(&["o", name, &interest.mark()]);
        self.exclusive(|| match self.engine.read(std::slice::from_ref(&note))?[0] {
            Some(_) => Ok(()),
            None => Ok(self.engine.write(&[(note.clone(), Vec::new())])?),
        })
    }

    pub(crate) fn bytes(&self, tile: &str) -> Result<Option<Vec<u8>>, LogError> {
        Ok(self.engine.read(&[key(&["t", tile])])?.pop().flatten())
    }

    /// Which records of each of these tiles came with it. The others another tile had brought.
    pub(crate) fn brought_by(&self, tiles: &[String]) -> Result<Vec<Part>, LogError> {
        let mut out = Vec::with_capacity(tiles.len());
        for some in tiles.chunks(READ as usize) {
            let tiles = self.load(some)?;
            let names: Vec<String> = tiles.iter().map(|tile| key(&["m", &tile.records[0].concept, &tile.id])).collect();
            for (tile, meta) in tiles.into_iter().zip(self.engine.read(&names)?) {
                let rows = rows_of(&tile, &read_meta(&meta.ok_or(LogError::Damaged)?)?);
                out.push((tile, rows));
            }
        }
        Ok(out)
    }

    /// The records a tile brought when it came.
    pub(crate) fn brought(&self, tile: &str) -> Result<Vec<Record>, LogError> {
        let (tile, rows) = self.brought_by(&[tile.to_owned()])?.remove(0);
        Ok(rows.into_iter().map(|at| tile.records[at].clone()).collect())
    }

    // Reading.

    /// The tiles to read for these concepts, or for all.
    pub(crate) fn parts(&self, concepts: Option<&[String]>, among: Among) -> Result<Vec<Part>, LogError> {
        let mut out = Vec::new();
        self.each_of_parts(concepts, among, |parts| {
            out.extend_from_slice(parts);
            Ok(())
        })?;
        Ok(out)
    }

    /// Gives what `parts` would, a share at a time.
    pub(crate) fn each_of_parts(&self, concepts: Option<&[String]>, among: Among, mut with: impl FnMut(&[Part]) -> Result<(), LogError>) -> Result<(), LogError> {
        let (names, metas): (Vec<String>, Vec<Meta>) = self.live(concepts, among)?.into_iter().unzip();
        self.in_shares(&names, |from, tiles| {
            let parts: Vec<Part> = tiles.into_iter().zip(&metas[from..]).map(|(tile, meta)| (tile.clone(), rows_of(&tile, meta))).collect();
            with(&parts)
        })
    }

    /// Where these records are. One that is not held is left out.
    pub(crate) fn places<'i>(&self, ids: impl Iterator<Item = &'i str>, among: Among) -> Result<Vec<Part>, LogError> {
        let mut out = Vec::new();
        self.each_of_places(ids, among, |parts| {
            out.extend_from_slice(parts);
            Ok(())
        })?;
        Ok(out)
    }

    /// Where these records are, a share at a time. One that is not held is left out.
    pub(crate) fn each_of_places<'i>(
        &self,
        ids: impl Iterator<Item = &'i str>,
        among: Among,
        mut with: impl FnMut(&[Part]) -> Result<(), LogError>,
    ) -> Result<(), LogError> {
        let ids: BTreeSet<&str> = ids.collect();
        let keys: Vec<String> = ids.iter().map(|id| key(&["r", id])).collect();
        let mut by_tile: BTreeMap<String, Vec<usize>> = BTreeMap::new();
        for found in self.engine.read(&keys)?.into_iter().flatten() {
            let place = parse(&found)?;
            let (Some(tile), Some(at)) = (place[0].as_str(), place[1].as_u64()) else { return Err(LogError::Damaged) };
            if among.is_some_and(|among| !among.contains(tile)) {
                continue;
            }
            by_tile.entry(tile.to_owned()).or_default().push(at as usize);
        }
        let (names, rows): (Vec<String>, Vec<Vec<usize>>) = by_tile.into_iter().unzip();
        self.in_shares(&names, |from, tiles| {
            let parts: Vec<Part> = tiles.into_iter().zip(rows[from..].iter().cloned()).collect();
            if parts.iter().any(|(tile, rows)| rows.iter().any(|&at| at >= tile.records.len())) {
                return Err(LogError::Damaged);
            }
            with(&parts)
        })
    }

    /// Loads tiles so many at a time that they take about as much memory as may be kept, and says where each share begins. A
    /// tile's size is known once it is read, so the first share is cut as if each were full, and the next by those before.
    fn in_shares(&self, names: &[String], mut with: impl FnMut(usize, Vec<Arc<Tile>>) -> Result<(), LogError>) -> Result<(), LogError> {
        let most = lock(&self.tiles).most;
        let (mut from, mut read) = (0_usize, 0_usize);
        while from < names.len() {
            let each = read.checked_div(from).map_or(MOST_BYTES, |each| each.max(1));
            let to = names.len().min(from + (most / IN_MEMORY / each).max(1));
            let tiles = self.load(&names[from..to])?;
            read += tiles.iter().map(|tile| tile.bytes.len()).sum::<usize>();
            with(from, tiles)?;
            from = to;
        }
        Ok(())
    }

    /// The tile that brought each of these records. One that is not held is left out.
    pub(crate) fn tiles_of<'i>(&self, ids: impl Iterator<Item = &'i str>) -> Result<HashMap<String, String>, LogError> {
        let ids: BTreeSet<&str> = ids.collect();
        let keys: Vec<String> = ids.iter().map(|id| key(&["r", id])).collect();
        let mut out = HashMap::new();
        for (id, found) in ids.into_iter().zip(self.engine.read(&keys)?) {
            if let Some(found) = found {
                out.insert(id.to_owned(), parse(&found)?[0].as_str().ok_or(LogError::Damaged)?.to_owned());
            }
        }
        Ok(out)
    }

    pub(crate) fn held<'i>(&self, ids: impl Iterator<Item = &'i str>) -> Result<HashMap<String, Record>, LogError> {
        let mut out = HashMap::new();
        self.each_of_places(ids, None, |parts| {
            let records = parts.iter().flat_map(|(tile, rows)| rows.iter().map(|&at| &tile.records[at]));
            out.extend(records.map(|r| (r.id.clone(), r.clone())));
            Ok(())
        })?;
        Ok(out)
    }

    /// The ids of the records that point at one, with this role or with any.
    pub(crate) fn pointing(&self, target: &str, role: Option<&str>) -> Result<Vec<String>, LogError> {
        let whole: Vec<&str> = ["l", target].into_iter().chain(role).collect();
        let found = self.engine.range(&format!("{}/", key(&whole)))?;
        found.iter().map(|(k, _)| last_of(k)).collect()
    }

    /// Whether a tile, or the name a remote has it under, was taken before, or had nothing for this interest.
    pub(crate) fn seen(&self, names: &[String], interest: Option<&Interest>) -> Result<Vec<bool>, LogError> {
        let keys: Vec<String> = names.iter().map(|n| key(&["x", n])).collect();
        let mut seen: Vec<bool> = self.engine.read(&keys)?.iter().map(Option::is_some).collect();
        if let Some(mark) = interest.map(Interest::mark) {
            let notes: Vec<String> = names.iter().map(|n| key(&["o", n, &mark])).collect();
            for (seen, note) in seen.iter_mut().zip(self.engine.read(&notes)?) {
                *seen |= note.is_some();
            }
        }
        Ok(seen)
    }

    /// What was noted of each of these sheets of keys in a mailbox: the first bytes of each step on it.
    pub(crate) fn on_sheets(&self, names: &[String]) -> Result<Vec<Option<Vec<u8>>>, LogError> {
        Ok(self.engine.read(&names.iter().map(|name| key(&["h", name])).collect::<Vec<_>>())?)
    }

    /// Notes that tiles held here are elsewhere under these names, and what is on these sheets.
    pub(crate) fn note_seen(&self, names: impl Iterator<Item = String>, sheets: BTreeMap<String, Vec<u8>>) -> Result<(), LogError> {
        let names: Vec<String> = names.collect();
        self.exclusive(|| {
            // Some are noted already when another mailbox takes the place of the one they were sent to.
            let new = names.iter().zip(self.seen(&names, None)?).filter(|(_, seen)| !seen);
            let mut notes: Vec<Entry> = new.map(|(name, _)| (key(&["x", name]), Vec::new())).collect();
            let sheet_names: Vec<String> = sheets.keys().cloned().collect();
            let held = self.on_sheets(&sheet_names)?;
            notes.extend(sheets.iter().zip(held).filter(|(_, held)| held.is_none()).map(|((name, on), _)| (key(&["h", name]), on.clone())));
            if notes.is_empty() {
                return Ok(());
            }
            Ok(self.engine.write(&notes)?)
        })
    }

    /// The tiles that a remote with these may lack, with their bytes.
    pub(crate) fn unsent(&self, there: impl Fn(&str) -> bool) -> Result<Vec<Arc<Tile>>, LogError> {
        let mut all = HashMap::new();
        for (k, v) in self.engine.range("m/")? {
            all.insert(last_of(&k)?, read_meta(&v)?);
        }
        // A tile made by a cut says nothing new once the tiles it was made from have been sent.
        fn known(id: &str, all: &HashMap<String, Meta>, there: &dyn Fn(&str) -> bool) -> bool {
            there(id) || all.get(id).is_some_and(|m| !m.from.is_empty() && m.from.iter().all(|x| known(x, all, there)))
        }
        let mine: Vec<String> = self.names()?.into_iter().filter(|id| !known(id, &all, &there)).collect();
        self.load(&mine)
    }

    /// The tiles whose records no larger tile covers.
    fn live(&self, concepts: Option<&[String]>, among: Among) -> Result<Vec<(String, Meta)>, LogError> {
        let read = |letter: &str| -> Result<Vec<Entry>, LogError> {
            let prefixes: BTreeSet<String> = match concepts {
                Some(concepts) => concepts.iter().map(|c| format!("{}/", key(&[letter, c]))).collect(),
                None => BTreeSet::from([format!("{letter}/")]),
            };
            let mut out = Vec::new();
            for prefix in prefixes {
                out.extend(self.engine.range(&prefix)?);
            }
            Ok(out)
        };
        let mut metas = BTreeMap::new();
        for (k, v) in read("m")? {
            metas.insert(last_of(&k)?, read_meta(&v)?);
        }
        let covers = read("v")?;
        // A tile that a cut made since is as good, when every record in it had come by then.
        fn in_time(id: &str, metas: &BTreeMap<String, Meta>, among: &HashSet<String>) -> bool {
            among.contains(id)
                || metas.get(id).is_some_and(|m| !m.from.is_empty() && m.from.iter().all(|x| in_time(x, metas, among)))
        }
        let known: HashSet<String> =
            metas.keys().filter(|id| among.is_none_or(|among| in_time(id, &metas, among))).cloned().collect();
        let mut covered = HashSet::new();
        for (k, v) in covers {
            // A cut made between the two reads names tiles the first did not see, so its marks wait.
            if texts(&parse(&v)?).ok_or(LogError::Damaged)?.iter().all(|id| known.contains(id)) {
                covered.insert(last_of(&k)?);
            }
        }
        Ok(metas.into_iter().filter(|(id, _)| known.contains(id) && !covered.contains(id)).collect())
    }

    fn open(&self, found: &[(String, Meta)]) -> Result<Vec<Part>, LogError> {
        let ids: Vec<String> = found.iter().map(|(id, _)| id.clone()).collect();
        let tiles = self.load(&ids)?.into_iter().zip(found);
        Ok(tiles.map(|(tile, (_, meta))| (tile.clone(), rows_of(&tile, meta))).collect())
    }

    pub(crate) fn load(&self, ids: &[String]) -> Result<Vec<Arc<Tile>>, LogError> {
        let mut at: HashMap<&str, Arc<Tile>> = HashMap::new();
        {
            let mut cache = lock(&self.tiles);
            at.extend(ids.iter().filter_map(|id| Some((id.as_str(), cache.get(id)?))));
        }
        let missing: Vec<&String> = ids.iter().filter(|id| !at.contains_key(id.as_str())).collect();
        if !missing.is_empty() {
            let keys: Vec<String> = missing.iter().map(|id| key(&["t", id])).collect();
            for (id, bytes) in missing.into_iter().zip(self.engine.read(&keys)?) {
                let tile = Tile::read(&bytes.ok_or(LogError::Damaged)?).map_err(|_| LogError::Damaged)?;
                if tile.id != *id {
                    return Err(LogError::Damaged);
                }
                let tile = Arc::new(tile);
                lock(&self.tiles).put(tile.clone());
                at.insert(id, tile);
            }
        }
        Ok(ids.iter().map(|id| at[id.as_str()].clone()).collect())
    }
}

fn rows_of(tile: &Tile, meta: &Meta) -> Vec<usize> {
    (0..tile.records.len()).filter(|at| !meta.repeats.contains(at)).collect()
}

/// Tiles in the order of stamps and ids, cut where `@cosys/penlog` cuts them.
fn pack(mut records: Vec<Record>) -> Result<Vec<Tile>, LogError> {
    records.sort_by(|a, b| a.stamp.cmp(&b.stamp).then_with(|| a.id.cmp(&b.id)));
    let mut out = Vec::new();
    let mut now: Vec<Record> = Vec::new();
    let mut size = 0;
    for r in records {
        let more = size_in(canonical_json(&r.to_json()).encode_utf16().count(), &r);
        if now.len() == MOST_RECORDS || (!now.is_empty() && size + more > MOST_BYTES) {
            out.push(Tile::pack(std::mem::take(&mut now)).map_err(LogError::Tile)?);
            size = 0;
        }
        now.push(r);
        size += more;
    }
    if !now.is_empty() {
        out.push(Tile::pack(now).map_err(LogError::Tile)?);
    }
    Ok(out)
}

fn entries_of(tile: &Tile, repeats: &HashSet<usize>) -> Vec<Entry> {
    let concept = &tile.records[0].concept;
    let mut out = vec![
        (key(&["t", &tile.id]), tile.bytes.clone()),
        (key(&["x", &tile.id]), Vec::new()),
        (key(&["m", concept, &tile.id]), meta(tile, repeats, &[])),
    ];
    for (at, r) in tile.records.iter().enumerate().filter(|(at, _)| !repeats.contains(at)) {
        out.push((key(&["r", &r.id]), text(&json!([tile.id, at]))));
        // What is sealed names no entity here, and would add one entry in two that says nothing.
        if !r.entity.is_empty() {
            out.push((key(&["e", &r.entity, concept, &r.id]), Vec::new()));
        }
        let links: BTreeSet<String> = r.refs.iter().map(|x| key(&["l", &x.target, &x.role, &r.id])).collect();
        out.extend(links.into_iter().map(|link| (link, Vec::new())));
    }
    out
}

fn meta(tile: &Tile, repeats: &HashSet<usize>, from: &[&str]) -> Vec<u8> {
    let stamps = || tile.records.iter().map(|r| r.stamp);
    let repeats: BTreeSet<usize> = repeats.iter().copied().collect();
    text(&json!({
        "count": tile.records.len(),
        "size": tile.bytes.len(),
        "zones": { "@stamp": [stamps().min(), stamps().max()] },
        "repeats": repeats,
        "from": from,
    }))
}

fn read_meta(bytes: &[u8]) -> Result<Meta, LogError> {
    let value = parse(bytes)?;
    let number = |name: &str| value[name].as_u64().map(|n| n as usize);
    let read = || {
        let repeats = value["repeats"].as_array()?.iter().map(|n| Some(n.as_u64()? as usize)).collect::<Option<_>>()?;
        Some(Meta { count: number("count")?, size: number("size")?, repeats, from: texts(&value["from"])? })
    };
    read().ok_or(LogError::Damaged)
}

fn text(value: &Value) -> Vec<u8> {
    value.to_string().into_bytes()
}

fn parse(bytes: &[u8]) -> Result<Value, LogError> {
    serde_json::from_slice(bytes).map_err(|_| LogError::Damaged)
}

fn texts(value: &Value) -> Option<Vec<String>> {
    value.as_array()?.iter().map(|x| Some(x.as_str()?.to_owned())).collect()
}

fn read_write(n: u64, bytes: &[u8]) -> Result<(String, Event), LogError> {
    let value = parse(bytes)?;
    let id = value["id"].as_str().ok_or(LogError::Damaged)?;
    let of = |name: &str| value.get(name).map_or(Some(Vec::new()), texts).ok_or(LogError::Damaged);
    Ok((format!("{n}.{id}"), Event { tiles: of("tiles")?, keys: of("keys")? }))
}

fn number(n: u64) -> String {
    format!("n/{n}")
}

/// Parts joined by slashes, each escaped as JavaScript's `encodeURIComponent` does.
fn key(parts: &[&str]) -> String {
    let mut out = String::new();
    for (i, part) in parts.iter().enumerate() {
        if i > 0 {
            out.push('/');
        }
        for byte in part.bytes() {
            if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
                out.push(byte as char);
            } else {
                out.push_str(&format!("%{byte:02X}"));
            }
        }
    }
    out
}

/// The last part of a key, as it was before it was escaped.
fn last_of(key: &str) -> Result<String, LogError> {
    let part = &key[key.rfind('/').map_or(0, |at| at + 1)..];
    let mut bytes = Vec::with_capacity(part.len());
    let mut rest = part.as_bytes();
    while let Some((&first, after)) = rest.split_first() {
        rest = after;
        if first != b'%' {
            bytes.push(first);
            continue;
        }
        let (pair, after) = rest.split_at_checked(2).ok_or(LogError::Damaged)?;
        let pair = std::str::from_utf8(pair).map_err(|_| LogError::Damaged)?;
        bytes.push(u8::from_str_radix(pair, 16).map_err(|_| LogError::Damaged)?);
        rest = after;
    }
    String::from_utf8(bytes).map_err(|_| LogError::Damaged)
}

/// Tiles read lately. The one not used for longest goes first.
struct Cache {
    /// Each with when it was last used and the memory it takes.
    held: HashMap<String, (Arc<Tile>, u64, usize)>,
    clock: u64,
    size: usize,
    most: usize,
}

impl Default for Cache {
    fn default() -> Self {
        Cache { held: HashMap::new(), clock: 0, size: 0, most: CACHE }
    }
}

impl Cache {
    fn get(&mut self, id: &str) -> Option<Arc<Tile>> {
        self.clock += 1;
        let (tile, used, _) = self.held.get_mut(id)?;
        *used = self.clock;
        Some(tile.clone())
    }
    fn put(&mut self, tile: Arc<Tile>) {
        self.clock += 1;
        let memory = tile.memory();
        self.size += memory;
        if let Some((_, _, old)) = self.held.insert(tile.id.clone(), (tile, self.clock, memory)) {
            self.size -= old;
        }
        self.trim(1);
    }
    /// Lets go of the oldest while there is too much, but for this many.
    fn trim(&mut self, least: usize) {
        while self.size > self.most && self.held.len() > least {
            let oldest = self.held.iter().min_by_key(|(_, (_, used, _))| *used).map(|(id, _)| id.clone());
            if let Some((_, _, old)) = oldest.and_then(|id| self.held.remove(&id)) {
                self.size -= old;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::MemoryEngine;

    #[test]
    fn keys_are_escaped_as_javascript_escapes_them_and_come_back() {
        // Node: ["r", "a/b %é~'😀"].map(encodeURIComponent).join('/')
        let odd = "a/b %é~'😀";
        assert_eq!(key(&["r", odd]), "r/a%2Fb%20%25%C3%A9~'%F0%9F%98%80");
        assert_eq!(last_of(&key(&["r", odd])).unwrap(), odd);
        assert_eq!(last_of("r/").unwrap(), "");
        assert!(last_of("r/%G").is_err());
    }

    #[test]
    fn the_last_number_is_found() {
        let store = Store::new(Box::new(MemoryEngine::default()));
        for n in 0..40 {
            assert_eq!(store.last().unwrap(), n);
            store.note_keys(&[format!("r{n}")]).unwrap();
            let (point, event) = store.event(n + 1).unwrap();
            assert_eq!(event, Event { tiles: vec![], keys: vec![format!("r{n}")] });
            assert_eq!(store.number_of(Some(&point)).unwrap(), Some(n + 1));
            assert_eq!(store.number_of(Some(&format!("{point}0"))).unwrap(), None);
        }
    }

    #[test]
    fn no_more_is_kept_at_hand_than_was_asked_for() {
        let mut cache = Cache::default();
        let tile = |n: i64| {
            let body = json!("x".repeat(1000));
            let record =
                Record { id: format!("r{n}"), concept: "note@1".into(), author: "a".into(), stamp: n, entity: String::new(), refs: vec![], body };
            Arc::new(Tile::pack(vec![record]).unwrap())
        };
        let tiles: Vec<_> = (0..10).map(tile).collect();
        let one = tiles[0].memory();
        tiles.iter().for_each(|tile| cache.put(tile.clone()));
        assert_eq!((cache.held.len(), cache.size), (10, 10 * one));
        cache.get(&tiles[0].id);
        cache.most = 3 * one;
        cache.trim(0);
        let left = |cache: &Cache| -> Vec<bool> { tiles.iter().map(|tile| cache.held.contains_key(&tile.id)).collect() };
        assert_eq!(left(&cache), [true, false, false, false, false, false, false, false, true, true]);
        // The newest stays though it is too large, or a search of one large tile would read it again each time.
        cache.most = 0;
        cache.put(tiles[4].clone());
        assert_eq!((left(&cache)[4], cache.held.len()), (true, 1));
        cache.trim(0);
        assert_eq!((cache.held.len(), cache.size), (0, 0));
    }

    #[test]
    fn a_record_that_came_since_it_was_looked_for_is_kept_once() {
        let store = Store::new(Box::new(MemoryEngine::default()));
        let record = |n: i64| Record {
            id: format!("r{n}"),
            concept: "note@1".into(),
            author: "a".into(),
            stamp: n,
            entity: String::new(),
            refs: vec![],
            body: json!(n),
        };
        let tile = |of: &[i64]| {
            let tile = Tile::pack(of.iter().map(|n| record(*n)).collect()).unwrap();
            (tile.id.clone(), tile)
        };
        assert_eq!(store.take(&[tile(&[1])], HashMap::new()), Ok(vec![Ok(1)]));
        // It was looked for before the first write, and not found.
        assert_eq!(store.take(&[tile(&[1, 2])], HashMap::new()), Ok(vec![Ok(1)]));
        assert_eq!(store.take(&[tile(&[1]), tile(&[1, 2])], HashMap::new()), Ok(vec![Ok(0), Ok(0)]));
        assert_eq!(store.held(["r1", "r2"].into_iter()).unwrap().len(), 2);
    }
}
