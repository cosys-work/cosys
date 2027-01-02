//! What records hold, by column: the numbers at each path side by side in the narrowest kind that
//! holds them exactly, each text once with a number in its place, and the rest as JSON. Series, vectors and arrays are read from here, and so are
//! the views ([`View`]) that TypeQL asks.
//!
//! It lives in memory and is brought up to a log by [`Columns::follow`], which opens only what came since. A record
//! that is redacted or moved away is closed here by the next `follow`, and its numbers are overwritten.
//!
//! ```
//! use cosys_penlog::{series::{self, Series}, Among, Columns, Record};
//!
//! let mut columns = Columns::new(&["level@1"]);
//! let body = serde_json::json!({ "v": [1.5, 2.5, 3.5], "step": 10 });
//! let whole = serde_json::json!({ "id": "a", "concept": "level@1", "author": "ana", "stamp": 100, "entity": "tank:1", "refs": [], "body": body });
//! columns.add(&Record::from_json(&whole).unwrap(), true);
//!
//! // Three numbers, ten apart, the last at the record's stamp.
//! let level = Series::stretches("level@1", "v", "step");
//! let points = series::points(&columns, &level, &Among::default());
//! assert!(points.settled);
//! assert_eq!(points.value.iter().map(|p| (p.at, p.value)).collect::<Vec<_>>(), [(80.0, 1.5), (90.0, 2.5), (100.0, 3.5)]);
//! ```

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Range;
use std::sync::{Arc, OnceLock};

use serde_json::{Map, Value};

use crate::content::number;
use crate::log::{Content, Log, LogError, SUPERSEDES};
use crate::record::{Record, Relation};

/// Numbers side by side, in the narrowest kind that holds every one of them exactly.
#[derive(Debug, Clone, PartialEq)]
pub enum Cells {
    U8(Vec<u8>),
    I16(Vec<i16>),
    I32(Vec<i32>),
    F32(Vec<f32>),
    F64(Vec<f64>),
}

/// Does the same with the numbers whatever their kind is, compiled for each.
macro_rules! of_any_kind {
    ($cells:expr, $all:ident => $do:expr) => {
        match $cells {
            $crate::columns::Cells::U8($all) => $do,
            $crate::columns::Cells::I16($all) => $do,
            $crate::columns::Cells::I32($all) => $do,
            $crate::columns::Cells::F32($all) => $do,
            $crate::columns::Cells::F64($all) => $do,
        }
    };
}
pub(crate) use of_any_kind;

impl Cells {
    fn holds(&self, xs: &[f64]) -> bool {
        let within = |low: f64, high: f64| xs.iter().all(|x| x.trunc() == *x && (low..=high).contains(x));
        match self {
            Cells::U8(_) => within(0.0, 255.0),
            Cells::I16(_) => within(i16::MIN.into(), i16::MAX.into()),
            Cells::I32(_) => within(i32::MIN.into(), i32::MAX.into()),
            Cells::F32(_) => xs.iter().all(|x| f64::from(*x as f32) == *x),
            Cells::F64(_) => true,
        }
    }

    fn numbers(&self) -> Vec<f64> {
        of_any_kind!(self, all => all.iter().map(|x| f64::from(*x)).collect())
    }

    /// Adds numbers at the end, in a wider kind first when this one does not hold them.
    pub(crate) fn extend(&mut self, xs: &[f64]) {
        while !self.holds(xs) {
            let all = self.numbers();
            *self = match self {
                Cells::U8(_) => Cells::I16(all.iter().map(|x| *x as i16).collect()),
                // `f32` does not hold every `i32`, and does hold every `i16`.
                Cells::I16(_) if xs.iter().all(|x| x.trunc() == *x && f64::from(*x as i32) == *x) => {
                    Cells::I32(all.iter().map(|x| *x as i32).collect())
                }
                Cells::I16(_) => Cells::F32(all.iter().map(|x| *x as f32).collect()),
                _ => Cells::F64(all),
            };
        }
        match self {
            Cells::U8(all) => all.extend(xs.iter().map(|x| *x as u8)),
            Cells::I16(all) => all.extend(xs.iter().map(|x| *x as i16)),
            Cells::I32(all) => all.extend(xs.iter().map(|x| *x as i32)),
            Cells::F32(all) => all.extend(xs.iter().map(|x| *x as f32)),
            Cells::F64(all) => all.extend(xs),
        }
    }

    fn overwrite(&mut self, run: Range<usize>) {
        of_any_kind!(self, all => all[run].fill(Default::default()));
    }

    pub(crate) fn at(&self, at: usize) -> f64 {
        of_any_kind!(self, all => all[at].into())
    }

    pub fn len(&self) -> usize {
        of_any_kind!(self, all => all.len())
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// The numbers at one path.
#[derive(Debug)]
pub(crate) struct Column {
    pub(crate) cells: Cells,
    /// For each row that has any, where they are and whether they are a list. A row without one has `None`.
    runs: Vec<Option<(usize, usize, bool)>>,
    /// The length of each row's vector, worked out when a cosine is first asked for.
    lengths: OnceLock<Vec<f64>>,
}

impl Column {
    pub(crate) fn run(&self, row: usize) -> Option<Range<usize>> {
        self.runs.get(row).copied().flatten().map(|(from, to, _)| from..to)
    }

    /// The numbers of a row that holds a list.
    pub(crate) fn list(&self, row: usize) -> Option<Range<usize>> {
        self.runs.get(row).copied().flatten().filter(|run| run.2).map(|(from, to, _)| from..to)
    }

    fn value(&self, row: usize) -> Option<Value> {
        let (from, to, list) = self.runs.get(row).copied().flatten()?;
        let one = |at| number(self.cells.at(at)).unwrap_or(Value::Null);
        Some(if list { (from..to).map(one).collect() } else { one(from) })
    }

    pub(crate) fn lengths(&self) -> &[f64] {
        self.lengths.get_or_init(|| {
            let long = |run: Range<usize>| of_any_kind!(&self.cells, all => all[run].iter().map(|x| f64::from(*x) * f64::from(*x)).sum::<f64>().sqrt());
            (0..self.runs.len()).map(|row| self.run(row).map_or(0.0, long)).collect()
        })
    }

    fn put(&mut self, row: usize, xs: &[f64], list: bool) {
        let from = self.cells.len();
        self.cells.extend(xs);
        if self.runs.len() <= row {
            self.runs.resize(row + 1, None);
        }
        self.runs[row] = Some((from, self.cells.len(), list));
        self.lengths = OnceLock::new();
    }

    fn drop_row(&mut self, row: usize) {
        if let Some(run) = self.run(row) {
            self.cells.overwrite(run);
            self.runs[row] = None;
            self.lengths = OnceLock::new();
        }
    }
}

/// Each word once, and a number that stands for it. One that nothing uses any more is not kept.
#[derive(Debug, Default)]
struct Words {
    numbers: HashMap<Arc<str>, u32>,
    /// The word of each number, and how many use it.
    words: Vec<(Arc<str>, usize)>,
    free: Vec<u32>,
}

impl Words {
    /// The number of a word, for one more that uses it.
    fn enter(&mut self, word: &str) -> u32 {
        if let Some(&number) = self.numbers.get(word) {
            return self.again(number);
        }
        let word: Arc<str> = word.into();
        let number = self.free.pop().unwrap_or_else(|| {
            self.words.push((word.clone(), 0));
            self.words.len() as u32 - 1
        });
        self.words[number as usize] = (word.clone(), 1);
        self.numbers.insert(word, number);
        number
    }

    fn again(&mut self, number: u32) -> u32 {
        self.words[number as usize].1 += 1;
        number
    }

    /// One less uses it. With the last, the word is gone from here.
    fn leave(&mut self, number: u32) {
        let (word, uses) = &mut self.words[number as usize];
        *uses -= 1;
        if *uses == 0 {
            self.numbers.remove(&**word);
            *word = "".into();
            self.free.push(number);
        }
    }

    fn word(&self, number: u32) -> &str {
        &self.words[number as usize].0
    }
}

/// The text at one path, for each row that has any.
#[derive(Debug, Default)]
struct Texts {
    words: Words,
    rows: Vec<Option<u32>>,
}

impl Texts {
    fn put(&mut self, row: usize, word: &str) {
        if self.rows.len() <= row {
            self.rows.resize(row + 1, None);
        }
        // Neighbours often have the same word, and then nothing has to be looked up.
        let before = row.checked_sub(1).and_then(|row| self.rows[row]).filter(|&number| self.words.word(number) == word);
        self.rows[row] = Some(match before {
            Some(number) => self.words.again(number),
            None => self.words.enter(word),
        });
    }

    fn drop_row(&mut self, row: usize) {
        if let Some(number) = self.rows.get_mut(row).and_then(Option::take) {
            self.words.leave(number);
        }
    }

    fn value(&self, row: usize) -> Option<Value> {
        let number = self.rows.get(row).copied().flatten()?;
        Some(self.words.word(number).into())
    }
}

/// How many rows share a note of their least and greatest stamp, so that a question about some time passes over the others.
const ZONE: usize = 1024;

/// The records of one concept, by column.
#[derive(Debug, Default)]
pub(crate) struct Table {
    pub(crate) ids: Vec<String>,
    pub(crate) stamps: Vec<i64>,
    zones: Vec<(i64, i64)>,
    authors: Texts,
    entities: Texts,
    /// By the number of an entity, the rows that are open and about it, in order.
    about: Vec<Vec<usize>>,
    refs: Vec<Vec<Relation>>,
    /// The least stamp of those that say they replace a row. Links stay when a record closes, so this only ever sinks.
    replaced: Vec<Option<i64>>,
    /// The same for records that are not here yet.
    awaited: HashMap<String, i64>,
    pub(crate) open: Vec<bool>,
    /// The rows that are not open, in order.
    closed: BTreeSet<usize>,
    /// The body without what is in `columns` and `texts`.
    rest: Vec<Value>,
    pub(crate) columns: BTreeMap<String, Column>,
    texts: BTreeMap<String, Texts>,
    at: HashMap<String, usize>,
}

/// A key that a path can go through.
fn is_plain(key: &str) -> bool {
    !key.is_empty() && !key.contains('.') && !key.starts_with('@')
}

/// Whether two objects on the way to a path are there, and what lies at its end.
pub(crate) fn value_at<'v>(body: &'v Value, path: &str) -> Option<&'v Value> {
    path.split('.').try_fold(body, |at, key| at.as_object()?.get(key))
}

impl Table {
    fn add(&mut self, r: &Record, open: bool) {
        let row = match self.at.get(&r.id) {
            Some(&row) => row,
            None => self.enter(r),
        };
        if self.open[row] == open {
            return;
        }
        self.open[row] = open;
        if open {
            self.closed.remove(&row);
            self.entities.put(row, &r.entity);
            let entity = self.entities.rows[row].expect("it was just put there") as usize;
            if self.about.len() <= entity {
                self.about.resize(entity + 1, Vec::new());
            }
            // One whose key came late lies before some that are there already.
            let of = &mut self.about[entity];
            of.insert(of.partition_point(|&x| x < row), row);
            let mut rest = r.body.clone();
            if let Value::Object(map) = &mut rest {
                self.take(row, "", map);
            }
            self.rest[row] = rest;
        } else {
            self.closed.insert(row);
            if let Some(entity) = self.entities.rows[row] {
                let of = &mut self.about[entity as usize];
                if let Ok(at) = of.binary_search(&row) {
                    of.remove(at);
                }
            }
            self.entities.drop_row(row);
            self.rest[row] = Value::Null;
            self.columns.values_mut().for_each(|column| column.drop_row(row));
            self.texts.values_mut().for_each(|column| column.drop_row(row));
        }
    }

    /// Makes a row for a record, closed at first, with what everybody may read of it.
    fn enter(&mut self, r: &Record) -> usize {
        let row = self.ids.len();
        self.at.insert(r.id.clone(), row);
        self.ids.push(r.id.clone());
        self.stamps.push(r.stamp);
        if row.is_multiple_of(ZONE) {
            self.zones.push((r.stamp, r.stamp));
        }
        let (least, greatest) = &mut self.zones[row / ZONE];
        (*least, *greatest) = ((*least).min(r.stamp), (*greatest).max(r.stamp));
        self.authors.put(row, &r.author);
        self.refs.push(r.refs.clone());
        self.open.push(false);
        self.closed.insert(row);
        self.rest.push(Value::Null);
        self.replaced.push(self.awaited.remove(&r.id));
        for old in r.refs.iter().filter(|x| x.role == SUPERSEDES) {
            let least = match self.at.get(&old.target) {
                Some(&old) => self.replaced[old].get_or_insert(r.stamp),
                None => self.awaited.entry(old.target.clone()).or_insert(r.stamp),
            };
            *least = r.stamp.min(*least);
        }
        row
    }

    pub(crate) fn entity(&self, row: usize) -> &str {
        self.entities.rows.get(row).copied().flatten().map_or("", |number| self.entities.words.word(number))
    }

    fn author(&self, row: usize) -> &str {
        self.authors.rows[row].map_or("", |number| self.authors.words.word(number))
    }

    /// Takes the numbers, the lists of numbers and the text out of an object.
    fn take(&mut self, row: usize, before: &str, map: &mut Map<String, Value>) {
        map.retain(|key, value| {
            if !is_plain(key) {
                return true;
            }
            let path = format!("{before}{key}");
            let finite = |x: &Value| x.as_f64().filter(|x| x.is_finite()).map(|x| x + 0.0);
            let (xs, list) = match value {
                Value::Number(_) => (finite(value).map(|x| vec![x]), false),
                Value::Array(items) if !items.is_empty() => (items.iter().map(finite).collect(), true),
                Value::Object(map) => {
                    self.take(row, &format!("{path}."), map);
                    (None, false)
                }
                Value::String(word) => {
                    self.texts.entry(path).or_default().put(row, word);
                    return false;
                }
                _ => (None, false),
            };
            let Some(xs) = xs else { return true };
            let new = || Column { cells: Cells::U8(vec![]), runs: vec![], lengths: OnceLock::new() };
            self.columns.entry(path).or_insert_with(new).put(row, &xs, list);
            false
        });
    }

    /// The body as it was written.
    pub(crate) fn body(&self, row: usize) -> Value {
        let mut body = self.rest[row].clone();
        let numbers = self.columns.iter().filter_map(|(path, column)| Some((path, column.value(row)?)));
        let texts = self.texts.iter().filter_map(|(path, column)| Some((path, column.value(row)?)));
        for (path, value) in numbers.chain(texts) {
            let (way, last) = path.rsplit_once('.').unwrap_or(("", path));
            let keys = way.split('.').filter(|key| !key.is_empty());
            let into = keys.into_iter().try_fold(&mut body, |at, key| at.get_mut(key));
            if let Some(Value::Object(map)) = into {
                map.insert(last.to_owned(), value);
            }
        }
        body
    }

    /// What lies at a path: of the body, or `@id`, `@author`, `@stamp`, `@entity` or `@ref.<role>`.
    pub(crate) fn value(&self, row: usize, path: &str) -> Option<Value> {
        match path {
            "@id" => return Some(self.ids[row].as_str().into()),
            "@author" => return Some(self.author(row).into()),
            "@stamp" => return Some(self.stamps[row].into()),
            "@entity" => return Some(self.entity(row).into()),
            _ => {}
        }
        if let Some(role) = path.strip_prefix("@ref.") {
            let mut found = self.refs[row].iter().filter(|x| x.role == role);
            return found.next().filter(|_| found.next().is_none()).map(|x| x.target.as_str().into());
        }
        if let Some(value) = self.columns.get(path).and_then(|column| column.value(row)) {
            return Some(value);
        }
        if let Some(value) = self.texts.get(path).and_then(|column| column.value(row)) {
            return Some(value);
        }
        let inside = format!("{path}.");
        let numbers = self.columns.range(inside.clone()..).next().is_some_and(|(p, _)| p.starts_with(&inside));
        let texts = self.texts.range(inside.clone()..).next().is_some_and(|(p, _)| p.starts_with(&inside));
        if numbers || texts {
            return value_at(&self.body(row), path).cloned();
        }
        value_at(&self.rest[row], path).cloned()
    }

    /// The one number at a path.
    pub(crate) fn number(&self, row: usize, path: &str) -> Option<f64> {
        if path == "@stamp" {
            return Some(self.stamps[row] as f64);
        }
        let column = self.columns.get(path)?;
        let (from, _, list) = column.runs.get(row).copied().flatten()?;
        (!list).then(|| column.cells.at(from))
    }

    /// The record as it can be read here.
    pub(crate) fn record(&self, row: usize, concept: &str) -> Record {
        Record { body: self.body(row), ..self.record_without_body(row, concept) }
    }

    pub(crate) fn record_without_body(&self, row: usize, concept: &str) -> Record {
        Record {
            id: self.ids[row].clone(),
            concept: concept.to_owned(),
            author: self.author(row).to_owned(),
            stamp: self.stamps[row],
            entity: self.entity(row).to_owned(),
            refs: self.refs[row].clone(),
            body: Value::Null,
        }
    }

    pub(crate) fn refs(&self, row: usize) -> &[Relation] {
        &self.refs[row]
    }

    /// The rows that pass, and the closed ones that might have.
    pub(crate) fn among(&self, f: &Among) -> (Vec<usize>, Vec<String>) {
        let to = f.to.into_iter().chain(f.as_of.map(|x| x as f64)).fold(f64::INFINITY, f64::min);
        let in_time = |least: i64, greatest: i64| f.from.is_none_or(|from| greatest as f64 >= from) && least as f64 <= to;
        // A correction may be stamped later, be about another entity, or be closed here. It counts all the same.
        let old = |row: usize| f.current && self.replaced[row].is_some_and(|by| f.as_of.is_none_or(|x| by <= x));
        let passes = |row: &usize| in_time(self.stamps[*row], self.stamps[*row]) && !old(*row);
        let rows = match &f.entities {
            // Only the rows of these are looked at, however many others there are.
            Some(of) => {
                let numbers: BTreeSet<u32> = of.iter().filter_map(|x| self.entities.words.numbers.get(x.as_str()).copied()).collect();
                let mut rows: Vec<usize> = numbers.iter().flat_map(|&x| &self.about[x as usize]).copied().filter(passes).collect();
                rows.sort_unstable();
                rows
            }
            None => {
                let mut rows = Vec::new();
                for (at, &(least, greatest)) in self.zones.iter().enumerate().filter(|(_, x)| in_time(x.0, x.1)) {
                    let zone = (at * ZONE..((at + 1) * ZONE).min(self.ids.len())).filter(|&row| self.open[row]);
                    // When both ends are in time, so is all between them.
                    if !f.current && in_time(least, least) && in_time(greatest, greatest) {
                        rows.extend(zone);
                    } else {
                        rows.extend(zone.filter(passes));
                    }
                }
                rows
            }
        };
        let mut without: Vec<String> = self.closed.iter().filter(|row| passes(row)).map(|&row| self.ids[row].clone()).collect();
        without.sort_unstable();
        (rows, without)
    }
}

/// Which records to read, as in `@cosys/penlog`. What is `None` narrows nothing.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Among {
    pub entities: Option<Vec<String>>,
    /// Stamps from here up to and with `to`. A series takes the times of its numbers instead.
    pub from: Option<f64>,
    pub to: Option<f64>,
    /// Leaves out what another record of the concept supersedes, such as a reading that was corrected.
    pub current: bool,
    /// Reads only what is stamped at or before this, corrections too, so the answer is the one of that time.
    pub as_of: Option<i64>,
}

/// What a reader found.
#[derive(Debug, Clone, PartialEq)]
pub struct Reading<T> {
    pub value: T,
    /// Whether a later record can only add to it. If not, one could take something out of it.
    pub settled: bool,
    /// Records of the concept that could not be read here and may have mattered.
    pub without: Vec<String>,
}

/// The records of some concepts in memory, by column.
#[derive(Debug, Default)]
pub struct Columns {
    pub(crate) tables: HashMap<String, Table>,
    at: u64,
}

impl Columns {
    /// Holds these concepts, by `name@version`, and nothing yet.
    pub fn new(concepts: &[&str]) -> Columns {
        Columns { tables: concepts.iter().map(|x| ((*x).to_owned(), Table::default())).collect(), at: 0 }
    }

    /// Takes in what a log was brought since the last time. Call it after every write and once at the start.
    pub fn follow(&mut self, log: &Log) -> Result<(), LogError> {
        let concepts: Vec<String> = self.tables.keys().cloned().collect();
        let (last, rows) = log.rows_since(self.at, &concepts)?;
        for row in rows {
            self.add(&row.record, row.content == Content::Open);
        }
        self.at = last;
        Ok(())
    }

    /// Adds one record, or says how it stands now when it is held. Of one that is not `open` its links stay, since a
    /// correction still counts. A concept that is not held here is passed over.
    pub fn add(&mut self, record: &Record, open: bool) {
        if let Some(table) = self.tables.get_mut(&record.concept) {
            table.add(record, open);
        }
    }

    /// A record as it can be read here, put together again.
    pub fn get(&self, concept: &str, id: &str) -> Option<Record> {
        let table = self.tables.get(concept)?;
        table.at.get(id).map(|&row| table.record(row, concept))
    }

    /// How many bytes the numbers take, of every concept.
    pub fn bytes(&self) -> usize {
        let columns = self.tables.values().flat_map(|table| table.columns.values());
        columns.map(|column| of_any_kind!(&column.cells, all => std::mem::size_of_val(all.as_slice()))).sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn record(id: &str, body: Value) -> Record {
        Record { id: id.into(), concept: "c@1".into(), author: "a".into(), stamp: 1, entity: "e".into(), refs: vec![], body }
    }

    #[test]
    fn a_body_comes_back_as_it_was() {
        let bodies = [
            json!({ "v": [1, 2, 3], "w": 0.5, "in": { "x": 7, "y": [0.1, 1], "deep": { "z": -1 } }, "t": "x", "n": null }),
            json!({ "v": [300, -1], "w": 1e21, "in": { "x": 70000, "deep": {} }, "a.b": 1, "@at": 2, "": 3 }),
            json!({ "v": [], "w": "text", "in": 5, "m": [1, null], "l": [[1, 2], { "q": 1 }] }),
            json!({ "v": [0.1], "w": 5e-324, "in": { "x": 18446744073709551615u64 }, "b": true }),
            json!([1, 2]),
            json!(3),
            json!({ "": { "": 1 } }),
        ];
        let mut columns = Columns::new(&["c@1"]);
        for (n, body) in bodies.iter().enumerate() {
            columns.add(&record(&n.to_string(), body.clone()), true);
        }
        for (n, body) in bodies.iter().enumerate() {
            // As JavaScript has numbers: every one is a double.
            let held = columns.get("c@1", &n.to_string()).unwrap().body;
            assert_eq!(crate::canonical_json(&held), crate::canonical_json(body));
        }
        let table = &columns.tables["c@1"];
        assert_eq!(table.value(0, "in.x"), Some(json!(7)));
        assert_eq!(table.value(0, "in"), Some(json!({ "x": 7, "y": [0.1, 1], "deep": { "z": -1 } })));
        assert_eq!((table.value(2, "in"), table.value(2, "in.x"), table.value(0, "v.x")), (Some(json!(5)), None, None));
    }

    #[test]
    fn numbers_lie_in_the_narrowest_kind() {
        let mut columns = Columns::new(&["c@1"]);
        let mut add = |id: &str, v: Value| {
            columns.add(&record(id, json!({ "v": v })), true);
            columns.bytes()
        };
        assert_eq!(add("1", json!([1, 255])), 2);
        assert_eq!(add("2", json!(-1)), 6);
        assert_eq!(add("3", json!(0.5)), 16);
        assert_eq!(add("4", json!(16_777_217)), 40);
        let mut columns = Columns::new(&["c@1"]);
        columns.add(&record("1", json!({ "v": 40_000 })), true);
        assert_eq!(columns.bytes(), 4);
        columns.add(&record("2", json!({ "v": 0.5 })), true);
        assert_eq!(columns.bytes(), 16);
    }

    #[test]
    fn a_closed_record_leaves_nothing_of_what_it_held() {
        let mut columns = Columns::new(&["c@1"]);
        let r = record("1", json!({ "v": [7, 8, 9], "t": "words" }));
        columns.add(&r, true);
        columns.add(&record("2", json!({ "v": [5] })), true);
        columns.add(&r, false);
        let table = &columns.tables["c@1"];
        assert_eq!(table.columns["v"].cells, Cells::U8(vec![0, 0, 0, 5]));
        assert_eq!((columns.get("c@1", "1").unwrap().body, table.entity(0)), (Value::Null, ""));
        // And comes back when its key does.
        columns.add(&r, true);
        assert_eq!(columns.get("c@1", "1"), Some(r));
    }

    /// What `Table::among` gave before it kept anything: a pass over every row.
    fn by_a_whole_pass(table: &Table, f: &Among) -> (Vec<usize>, Vec<String>) {
        let to = f.to.into_iter().chain(f.as_of.map(|x| x as f64)).fold(f64::INFINITY, f64::min);
        let counts = |row: &usize| f.as_of.is_none_or(|x| table.stamps[*row] <= x);
        let says = |row: usize| table.refs[row].iter().filter(|x| f.current && x.role == SUPERSEDES).map(|x| x.target.as_str());
        let old: BTreeSet<&str> = (0..table.ids.len()).filter(counts).flat_map(says).collect();
        let (mut rows, mut without) = (Vec::new(), Vec::new());
        for row in 0..table.ids.len() {
            let stamp = table.stamps[row] as f64;
            if f.from.is_some_and(|from| stamp < from) || stamp > to || old.contains(table.ids[row].as_str()) {
                continue;
            }
            if !table.open[row] {
                without.push(table.ids[row].clone());
            } else if f.entities.as_ref().is_none_or(|of| of.iter().any(|x| x == table.entity(row))) {
                rows.push(row);
            }
        }
        without.sort_unstable();
        (rows, without)
    }

    #[test]
    fn what_is_kept_answers_as_a_whole_pass_in_any_order() {
        for seed in 1..=60u64 {
            let mut state = seed;
            let mut below = |n: u64| {
                state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
                (state >> 33) % n
            };
            // Some histories reach past one zone.
            let many = if seed % 10 == 0 { 2 * ZONE as u64 + 50 } else { 40 };
            let mut all: Vec<Record> = (0..many)
                .map(|i| {
                    // Of any record, one that comes later, one never seen, and itself.
                    let refs = (0..below(3)).map(|_| Relation { role: ["supersedes", "about"][below(3) as usize / 2].into(), target: format!("r{}", below(many + 5)) }).collect();
                    let body = json!({ "n": below(9), "t": format!("word {}", below(4)), "in": { "t": "x" } });
                    Record { id: format!("r{i}"), stamp: below(60) as i64 - 10, entity: ["", "a", "b", "c"][below(4) as usize].into(), refs, ..record("", body) }
                })
                .collect();
            let mut columns = Columns::new(&["c@1"]);
            let mut held = Vec::new();
            while let Some(r) = (!all.is_empty()).then(|| all.swap_remove(below(all.len() as u64) as usize)) {
                columns.add(&r, below(4) > 0);
                held.push(r);
                let again = &held[below(held.len() as u64) as usize];
                columns.add(again, below(2) > 0);
                if many > 40 && !all.is_empty() && below(200) > 0 {
                    continue;
                }
                let table = &columns.tables["c@1"];
                for _ in 0..12 {
                    let some = |x: u64| (x > 0).then_some(x as f64 - 12.0);
                    let entities = [None, Some(vec!["a".to_owned()]), Some(vec!["b".into(), "".into(), "b".into(), "zz".into()]), Some(vec![])][below(4) as usize].clone();
                    let f = Among { entities, from: some(below(60)), to: some(below(80)), current: below(2) > 0, as_of: some(below(60)).map(|x| x as i64) };
                    assert_eq!(table.among(&f), by_a_whole_pass(table, &f), "seed {seed}, {f:?}");
                }
            }
            let table = &columns.tables["c@1"];
            for r in &held {
                let row = table.at[&r.id];
                let expected = if table.open[row] { r.clone() } else { Record { entity: String::new(), body: Value::Null, ..r.clone() } };
                assert_eq!(table.record(row, "c@1"), expected);
            }
        }
    }

    #[test]
    fn a_word_goes_with_the_last_record_that_has_it() {
        let mut columns = Columns::new(&["c@1"]);
        let of = |id: &str, entity: &str| Record { entity: entity.into(), ..record(id, json!({ "t": format!("secret of {entity}"), "in": { "t": "shared" } })) };
        let (a, b) = (of("1", "ana"), of("2", "bo"));
        columns.add(&a, true);
        columns.add(&b, true);
        columns.add(&a, false);
        let shown = format!("{columns:?}");
        assert!(!shown.contains("ana") && !shown.contains("secret of ana"), "{shown}");
        assert!(shown.contains("secret of bo") && shown.contains("shared"));
        // Its place is taken by the next word, which is not mixed up with it.
        columns.add(&of("3", "cy"), true);
        assert_eq!(columns.get("c@1", "3"), Some(of("3", "cy")));
        columns.add(&a, true);
        assert_eq!((columns.get("c@1", "1"), columns.get("c@1", "2")), (Some(a), Some(b)));
    }
}
