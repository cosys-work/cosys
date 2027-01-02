//! What changed from one body to the next: the same form as `diffOf` and `withDiff` in `@cosys/penlog`.
//!
//! ```json
//! { "@diff": {
//!   "put":    [ [path, value] ],
//!   "cut":    [ path ],
//!   "splice": [ [path, start, count, insert] ],
//!   "cells":  [ [path, leaf, at, v] ]
//! } }
//! ```
//!
//! A path leads to a value of the old body, and no path leads to or through another. Places in a text are counted in UTF-16 units, as
//! JavaScript counts them. A list of numbers is cut into leaves of `leaf`, and `v` has the new numbers of the leaves that `at` names.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;

use serde_json::{json, Map, Value};

use crate::content::{number, packed};
use crate::json::{by_key, canonical_json, is_deep, MOST_DEEP};
use crate::log::{Content, LogError, Row, SUPERSEDES};
use crate::record::Record;
use crate::sealed::Opened;

const DIFF: &str = "@diff";
/// Sizes of a leaf that a writer tries. A reader takes any.
const LEAVES: [usize; 5] = [1, 4, 16, 64, 256];
/// A shorter list of numbers stays JSON in the seal, and a shorter text is as soon written whole.
const LEAST: usize = 16;

/// What was given as a diff is not one, or is not one of this body. It says why.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NotADiff(pub &'static str);

impl std::fmt::Display for NotADiff {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "this is not a diff: {}", self.0)
    }
}

impl std::error::Error for NotADiff {}

/// Whether a body holds only what changed. An app's own body never has this key alone.
pub fn is_diff(body: &Value) -> bool {
    body.as_object().is_some_and(|map| map.len() == 1 && map.contains_key(DIFF))
}

// Writing.

enum Op {
    Put(Vec<Value>, Value),
    Cut(Vec<Value>),
    Splice(Vec<Value>, usize, usize, Value),
    Cells(Vec<Value>, usize, Vec<usize>, Vec<Value>),
}

struct Found {
    ops: Vec<Op>,
    /// About how many bytes the ops take, and the new value whole.
    cost: usize,
    whole: usize,
}

/// Bytes of each number when packed, if these are all numbers.
fn width(items: &[Value]) -> Option<usize> {
    if items.is_empty() {
        return Some(1);
    }
    packed(items).map(|(_, bytes)| bytes.len() / items.len())
}

/// About how many bytes a value takes in the seal.
fn size(value: &Value) -> usize {
    match value {
        Value::String(text) => text.encode_utf16().count() + 2,
        Value::Number(_) => canonical_json(value).len(),
        Value::Array(items) => match (items.len() >= LEAST).then(|| width(items)).flatten() {
            Some(width) => items.len() * width + 8,
            None => 2 + items.iter().map(|x| size(x) + 1).sum::<usize>(),
        },
        Value::Object(map) => 2 + map.iter().map(|(k, v)| k.encode_utf16().count() + 4 + size(v)).sum::<usize>(),
        _ => 4,
    }
}

fn path_size(path: &[Value]) -> usize {
    6 + path.iter().map(|x| size(x) + 1).sum::<usize>()
}

/// Equal as JavaScript has it, where every number is a double.
fn alike(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        (Value::Array(a), Value::Array(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| alike(a, b)),
        (Value::Object(a), Value::Object(b)) => a.len() == b.len() && a.iter().all(|(k, a)| b.get(k).is_some_and(|b| alike(a, b))),
        _ => a == b,
    }
}

/// How many are alike from the front, and then from the back.
fn ends<T>(a: &[T], b: &[T], same: impl Fn(&T, &T) -> bool) -> (usize, usize) {
    let front = a.iter().zip(b).take_while(|(a, b)| same(a, b)).count();
    let back = a[front..].iter().rev().zip(b[front..].iter().rev()).take_while(|(a, b)| same(a, b)).count();
    (front, back)
}

fn put(path: &[Value], value: &Value) -> Found {
    let whole = size(value);
    Found { ops: vec![Op::Put(path.to_vec(), value.clone())], cost: path_size(path) + whole, whole }
}

fn splice(path: &[Value], start: usize, count: usize, insert: Value, whole: usize) -> Found {
    let cost = path_size(path) + 12 + size(&insert);
    Found { ops: vec![Op::Splice(path.to_vec(), start, count, insert)], cost, whole }
}

fn least(a: Found, b: Found) -> Found {
    if b.cost < a.cost {
        b
    } else {
        a
    }
}

fn in_text(a: &str, b: &str, path: &[Value]) -> Found {
    let whole = put(path, &b.into());
    let units = |x: &[char]| x.iter().map(|c| c.len_utf16()).sum::<usize>();
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    if units(&a).min(units(&b)) < LEAST {
        return whole;
    }
    let (front, back) = ends(&a, &b, |a, b| a == b);
    let insert: String = b[front..b.len() - back].iter().collect();
    let (start, count, size) = (units(&a[..front]), units(&a[front..a.len() - back]), whole.whole);
    least(whole, splice(path, start, count, insert.into(), size))
}

/// The leaves that changed, in the size of leaf that takes the least room.
fn in_numbers(a: &[Value], b: &[Value], path: &[Value], whole: usize) -> Found {
    let changed: Vec<usize> = (0..b.len()).filter(|i| !alike(&a[*i], &b[*i])).collect();
    let values: Vec<Value> = changed.iter().map(|i| b[*i].clone()).collect();
    let each = width(&values).unwrap_or(8);
    let of = |leaf: usize| {
        let mut at: Vec<usize> = changed.iter().map(|i| i / leaf).collect();
        at.dedup();
        let places: Vec<Value> = at.iter().map(|x| Value::from(*x)).collect();
        let cost = path_size(path) + 16 + at.len() * (width(&places).unwrap_or(8) + leaf * each);
        (cost, leaf, at)
    };
    let (cost, leaf, at) = LEAVES.into_iter().map(of).min_by_key(|x| x.0).expect("there are sizes of leaf");
    let v = at.iter().flat_map(|place| b[place * leaf..b.len().min((place + 1) * leaf)].iter().cloned()).collect();
    Found { ops: vec![Op::Cells(path.to_vec(), leaf, at, v)], cost, whole }
}

fn joined(parts: Vec<Found>, cuts: Vec<Vec<Value>>, whole: usize) -> Found {
    let cost = parts.iter().map(|p| p.cost).sum::<usize>() + cuts.iter().map(|p| path_size(p)).sum::<usize>();
    let ops = cuts.into_iter().map(Op::Cut).chain(parts.into_iter().flat_map(|p| p.ops)).collect();
    Found { ops, cost, whole }
}

fn inside(path: &[Value], step: Value) -> Vec<Value> {
    path.iter().cloned().chain([step]).collect()
}

fn changed(a: &Value, b: &Value, path: &[Value]) -> Found {
    if alike(a, b) {
        return Found { ops: vec![], cost: 0, whole: size(b) };
    }
    match (a, b) {
        (Value::String(a), Value::String(b)) => in_text(a, b, path),
        (Value::Array(a), Value::Array(all)) => {
            let whole = put(path, b);
            let size = whole.whole;
            let (front, back) = ends(a, all, alike);
            let insert = all[front..all.len() - back].to_vec();
            let best = least(whole, splice(path, front, a.len() - back - front, insert.into(), size));
            if a.len() != all.len() {
                return best;
            }
            if all.len() >= LEAST && a.iter().chain(all).all(Value::is_number) {
                return least(best, in_numbers(a, all, path, size));
            }
            let parts = a.iter().zip(all).enumerate().map(|(i, (a, b))| changed(a, b, &inside(path, i.into()))).collect();
            least(best, joined(parts, vec![], size))
        }
        (Value::Object(a), Value::Object(all)) => {
            let whole = put(path, b);
            let mut entries: Vec<_> = all.iter().collect();
            entries.sort_by(|(a, _), (b, _)| by_key(a, b));
            let part = |(k, y): (&String, &Value)| {
                let at = inside(path, k.clone().into());
                a.get(k).map_or_else(|| put(&at, y), |x| changed(x, y, &at))
            };
            let parts = entries.into_iter().map(part).collect();
            let cuts = a.keys().filter(|k| !all.contains_key(*k)).map(|k| inside(path, k.clone().into())).collect();
            least(joined(parts, cuts, whole.whole), whole)
        }
        _ => put(path, b),
    }
}

/// What changed from `old` to `next`, or `None` when that takes as much room as `next` itself. No change at all is a diff with no
/// parts.
pub fn diff_of(old: &Value, next: &Value) -> Option<Value> {
    let Found { ops, cost, whole } = changed(old, next, &[]);
    if cost >= whole || ops.iter().any(|op| matches!(op, Op::Put(path, _) if path.is_empty())) {
        return None;
    }
    let mut parts = Map::new();
    for op in ops {
        let (name, part) = match op {
            Op::Put(path, value) => ("put", json!([path, value])),
            Op::Cut(path) => ("cut", path.into()),
            Op::Splice(path, start, count, insert) => ("splice", json!([path, start, count, insert])),
            Op::Cells(path, leaf, at, v) => ("cells", json!([path, leaf, at, v])),
        };
        if let Value::Array(all) = parts.entry(name).or_insert_with(|| json!([])) {
            all.push(part);
        }
    }
    Some(json!({ DIFF: parts }))
}

// Reading.

pub(crate) enum Change<'a> {
    Put(&'a Value),
    Cut,
    Splice(usize, usize, &'a Value),
    Cells(usize, Vec<usize>, &'a [Value]),
}

/// A whole number as JavaScript takes it for a place: `1` and `1.0` alike.
fn place(x: &Value) -> Option<usize> {
    let x = x.as_f64()?;
    (x.trunc() == x && (0.0..=crate::record::MOST as f64).contains(&x)).then_some(x as usize)
}

pub(crate) type Path = Vec<Value>;

/// The parts of a diff that anyone can have written. Nothing is said of the body it belongs to.
pub(crate) fn changes(body: &Value) -> Result<Vec<(Path, Change<'_>)>, NotADiff> {
    if !is_diff(body) {
        return Err(NotADiff("it has no @diff"));
    }
    let parts = body[DIFF].as_object().ok_or(NotADiff("its parts have no names"))?;
    let mut out = Vec::new();
    for (name, all) in parts {
        let all = all.as_array().ok_or(NotADiff("a part of one is a list"))?;
        for part in all {
            let items = part.as_array().ok_or(NotADiff("a change is a list"))?;
            let (path, change) = match (name.as_str(), items.as_slice()) {
                ("put", [path, value]) => (path, Change::Put(value)),
                ("cut", _) => (part, Change::Cut),
                ("splice", [path, start, count, insert]) if insert.is_string() || insert.is_array() => {
                    let (Some(start), Some(count)) = (place(start), place(count)) else {
                        return Err(NotADiff("a splice says where, how many and what"));
                    };
                    (path, Change::Splice(start, count, insert))
                }
                ("cells", [path, leaf, Value::Array(at), Value::Array(v)]) => {
                    let places: Option<Vec<usize>> = at.iter().map(place).collect();
                    let (Some(leaf), Some(at)) = (place(leaf).filter(|x| *x > 0), places) else {
                        return Err(NotADiff("cells say a leaf, places and numbers"));
                    };
                    if !v.iter().all(Value::is_number) || !at.is_sorted_by(|a, b| a < b) {
                        return Err(NotADiff("the places of cells rise, and have numbers"));
                    }
                    (path, Change::Cells(leaf, at, v))
                }
                _ => return Err(NotADiff("a change has not its parts")),
            };
            let steps = path.as_array().filter(|x| x.len() <= MOST_DEEP).ok_or(NotADiff("a path is keys and places"))?;
            let steps: Option<Path> = steps.iter().map(|x| if x.is_string() { Some(x.clone()) } else { place(x).map(Value::from) }).collect();
            let steps = steps.ok_or(NotADiff("a path is keys and places"))?;
            if steps.is_empty() && matches!(change, Change::Put(_) | Change::Cut) {
                return Err(NotADiff("a body that is put whole is no diff"));
            }
            out.push((steps, change));
        }
        if !["put", "cut", "splice", "cells"].contains(&name.as_str()) {
            return Err(NotADiff("it has a part of another name"));
        }
    }
    let named: HashSet<&[Value]> = out.iter().map(|(path, _)| path.as_slice()).collect();
    if named.len() < out.len() || out.iter().any(|(path, _)| (0..path.len()).any(|n| named.contains(&path[..n]))) {
        return Err(NotADiff("one change is at or inside another"));
    }
    Ok(out)
}

/// Whether it is in the form of a diff, whatever body it belongs to.
pub(crate) fn check_form(body: &Value) -> Result<(), NotADiff> {
    changes(body).map(|_| ())
}

/// The byte at which a text has this many UTF-16 units before it, if that is between two characters.
fn byte_at(text: &str, units: usize) -> Option<usize> {
    let mut before = 0;
    for (at, c) in text.char_indices() {
        if before >= units {
            return (before == units).then_some(at);
        }
        before += c.len_utf16();
    }
    (before == units).then_some(text.len())
}

fn apply(at: &mut Value, change: Change<'_>) -> Result<(), NotADiff> {
    match change {
        Change::Put(value) => *at = value.clone(),
        Change::Cut => return Err(NotADiff("only a key is cut")),
        Change::Splice(start, count, insert) => {
            let end = start.checked_add(count).ok_or(NotADiff("a splice lies outside"))?;
            match (at, insert) {
                (Value::String(text), Value::String(insert)) => {
                    let (Some(from), Some(to)) = (byte_at(text, start), byte_at(text, end)) else {
                        return Err(NotADiff("a splice lies outside its text"));
                    };
                    text.replace_range(from..to, insert);
                }
                (Value::Array(items), Value::Array(insert)) if end <= items.len() => {
                    items.splice(start..end, insert.iter().cloned());
                }
                _ => return Err(NotADiff("a splice lies outside its list")),
            }
        }
        Change::Cells(leaf, places, v) => {
            let Some(items) = at.as_array_mut().filter(|x| x.iter().all(Value::is_number)) else {
                return Err(NotADiff("cells are of a list of numbers"));
            };
            let mut left = v;
            for place in places {
                let start = place.checked_mul(leaf).filter(|x| *x < items.len()).ok_or(NotADiff("cells lie outside their list"))?;
                let count = leaf.min(items.len() - start);
                let (own, rest) = left.split_at_checked(count).ok_or(NotADiff("cells have fewer numbers than places"))?;
                for (item, x) in items[start..].iter_mut().zip(own) {
                    *item = x.as_f64().and_then(number).ok_or(NotADiff("cells have numbers"))?;
                }
                left = rest;
            }
            if !left.is_empty() {
                return Err(NotADiff("cells have more numbers than places"));
            }
        }
    }
    Ok(())
}

/// The next body, from the one that the diff was made of.
pub fn with_diff(old: &Value, diff: &Value) -> Result<Value, NotADiff> {
    let mut next = old.clone();
    for (path, change) in changes(diff)? {
        let Some((last, above)) = path.split_last() else {
            apply(&mut next, change)?;
            continue;
        };
        let mut at = &mut next;
        for step in above {
            at = match (at, step) {
                (Value::Object(map), Value::String(key)) => map.get_mut(key),
                (Value::Array(items), Value::Number(_)) => place(step).and_then(|n| items.get_mut(n)),
                _ => None,
            }
            .ok_or(NotADiff("a path leads nowhere"))?;
        }
        match (at, last, change) {
            (Value::Object(map), Value::String(key), Change::Put(value)) => {
                map.insert(key.clone(), value.clone());
            }
            (Value::Object(map), Value::String(key), Change::Cut) => {
                map.remove(key).ok_or(NotADiff("no such key to cut"))?;
            }
            (Value::Object(map), Value::String(key), change) => {
                apply(map.get_mut(key).ok_or(NotADiff("a path leads nowhere"))?, change)?;
            }
            (Value::Array(items), Value::Number(_), change) => {
                let item = place(last).and_then(|n| items.get_mut(n));
                apply(item.ok_or(NotADiff("a place is not in its list"))?, change)?;
            }
            _ => return Err(NotADiff("a path leads nowhere")),
        }
    }
    if is_deep(&next) {
        return Err(NotADiff("its body could not be kept"));
    }
    Ok(next)
}

/// The concept of a version written whole by itself, when what it was made of is about to go. It is no version: it says
/// what one read as, which then stays readable, and so do those after it. A log writes it when it redacts or moves.
pub const WHOLE_VERSION: &str = "whole-version@1";
/// The role that points from it to that version.
pub const WHOLE_OF: &str = "whole-of";

/// The version that a record of [`WHOLE_VERSION`] is about.
pub(crate) fn whole_of(record: &Record) -> Option<&str> {
    record.refs.iter().find(|x| x.role == WHOLE_OF).map(|x| x.target.as_str())
}

/// What is known of a version: its whole body, or how it is closed here.
type Made = Result<Arc<Value>, Content>;

/// The version that a diff is of: the first that it takes the place of.
pub(crate) fn base_of(record: &Record) -> Option<&str> {
    record.refs.iter().find(|x| x.role == SUPERSEDES).map(|x| x.target.as_str())
}

/// Puts the whole body in every row that holds only what changed. A row that cannot be made whole is closed as the version it was made of is:
/// `read` gives those with these ids as they were written, and one that it does not give has not come. Nothing is made up for it. `copied`
/// gives what some of these read as, by their ids, where that is held whole since the version they were made of is gone.
pub(crate) fn make_whole(
    rows: &mut [Row],
    is_small: impl Fn(&Row) -> bool,
    read: impl Fn(Vec<String>) -> Result<Vec<Row>, LogError>,
    copied: impl Fn(&[&Row]) -> Result<HashMap<String, Value>, LogError>,
    check: impl Fn(&str, Opened) -> Result<Opened, String>,
) -> Result<(), LogError> {
    let small: Vec<usize> = (0..rows.len()).filter(|&at| is_small(&rows[at])).collect();
    if small.is_empty() {
        return Ok(());
    }
    let here: HashMap<&str, &Row> = rows.iter().map(|row| (row.record.id.as_str(), row)).collect();
    let mut brought: HashMap<String, Row> = HashMap::new();
    let mut copies = copied(&small.iter().map(|&at| &rows[at]).collect::<Vec<_>>())?;
    let bases = |small: Vec<&Row>, copies: &HashMap<String, Value>| -> BTreeSet<String> {
        small.into_iter().filter(|row| !copies.contains_key(&row.record.id)).filter_map(|row| base_of(&row.record)).map(str::to_owned).collect()
    };
    let mut want = bases(small.iter().map(|&at| &rows[at]).collect(), &copies);
    loop {
        want.retain(|id| !here.contains_key(id.as_str()) && !brought.contains_key(id));
        if want.is_empty() {
            break;
        }
        let found = read(std::mem::take(&mut want).into_iter().collect())?;
        let small: Vec<&Row> = found.iter().filter(|row| is_small(row)).collect();
        copies.extend(copied(&small)?);
        want = bases(small, &copies);
        brought.extend(found.into_iter().map(|row| (row.record.id.clone(), row)));
    }
    let held = |id: &str| here.get(id).copied().or_else(|| brought.get(id));
    let mut done: HashMap<&str, Made> = copies.iter().map(|(id, body)| (id.as_str(), Ok(Arc::new(body.clone())))).collect();
    for &at in &small {
        // Down to what is whole and then up again, without calling itself: a chain from elsewhere may be of any length.
        let mut up: Vec<&Row> = Vec::new();
        let mut seen = HashSet::new();
        let mut row = &rows[at];
        let invalid = |why: &str| Err(Content::Invalid(why.to_owned()));
        let mut below = loop {
            if let Some(made) = done.get(row.record.id.as_str()) {
                break made.clone();
            }
            if row.content != Content::Open {
                break Err(row.content.clone());
            }
            if !is_small(row) {
                let made: Made = Ok(Arc::new(row.record.body.clone()));
                done.insert(&row.record.id, made.clone());
                break made;
            }
            if !seen.insert(row.record.id.as_str()) {
                break invalid("it is made from itself");
            }
            up.push(row);
            let Some(base) = base_of(&row.record) else { break invalid("it names no version it was made of") };
            let Some(next) = held(base) else { break Err(Content::Sealed) };
            let same = (&next.record.concept, &next.record.entity) == (&row.record.concept, &row.record.entity);
            if next.content == Content::Open && !same {
                break invalid(&format!("{base} is not a version of the same thing"));
            }
            row = next;
        };
        for row in up.into_iter().rev() {
            below = below.and_then(|old| with_diff(&old, &row.record.body).map(Arc::new).map_err(|why| Content::Invalid(why.to_string())));
            done.insert(&row.record.id, below.clone());
        }
    }
    let made: Vec<Made> = small.iter().map(|&at| done.remove(rows[at].record.id.as_str()).expect("made above")).collect();
    drop(done);
    for (at, made) in small.into_iter().zip(made) {
        let Row { record, content } = &mut rows[at];
        // The door saw only what changed.
        let read = made.and_then(|body| {
            let whole = Opened { entity: record.entity.clone(), body: Arc::unwrap_or_clone(body) };
            check(&record.concept, whole).map_err(Content::Invalid)
        });
        match read {
            Ok(read) => record.body = read.body,
            Err(why) => {
                (record.entity, record.body) = (String::new(), Value::Null);
                *content = why;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    #[test]
    fn reads_as_the_shared_vectors_say() {
        let all: Vec<Value> = serde_json::from_str(include_str!("../../../packages/penlog/vectors/diff.json")).unwrap();
        assert!(all.len() > 40);
        for x in &all {
            let next = with_diff(&x["old"], &x["diff"]);
            if x["refused"] == true {
                assert!(next.is_err(), "{}", x["diff"]);
                continue;
            }
            assert_eq!(canonical_json(&next.unwrap()), canonical_json(&x["next"]));
            // What is written here is as small, and gives the same.
            let mine = diff_of(&x["old"], &x["next"]).unwrap();
            assert!(canonical_json(&mine).len() <= canonical_json(&x["diff"]).len().max(16), "{mine}");
            assert_eq!(canonical_json(&with_diff(&x["old"], &mine).unwrap()), canonical_json(&x["next"]));
        }
    }

    fn value() -> impl Strategy<Value = Value> {
        let leaf = prop_oneof![
            Just(Value::Null),
            (-3i64..300).prop_map(Value::from),
            (-5.0..5.0f64).prop_map(Value::from),
            "[aé😀]{0,20}".prop_map(Value::from),
            prop::collection::vec(0u8..9, 0..90).prop_map(Value::from),
        ];
        leaf.prop_recursive(3, 24, 4, |inner| {
            prop_oneof![
                prop::collection::vec(inner.clone(), 0..4).prop_map(Value::from),
                prop::collection::btree_map("[ab19]", inner, 0..4).prop_map(|all| Value::Object(all.into_iter().collect())),
            ]
        })
    }
    fn touched(value: &Value, by: &Value, n: usize) -> Value {
        let mut out = value.clone();
        match &mut out {
            Value::Array(all) if !all.is_empty() => {
                let at = n % all.len();
                match n % 3 {
                    0 => all[at] = touched(&all[at], by, n / 2),
                    1 => all.insert(at, by.clone()),
                    _ => drop(all.remove(at)),
                }
            }
            Value::Object(all) if !all.is_empty() => {
                let key = all.keys().nth(n % all.len()).unwrap().clone();
                match n % 4 {
                    0 => drop(all.remove(&key)),
                    _ => all[&key] = touched(&all[&key], by, n / 2),
                }
            }
            Value::String(text) => *text = text.chars().enumerate().map(|(i, c)| if i == n % 7 { '😁' } else { c }).collect(),
            _ => return by.clone(),
        }
        out
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(2000))]
        #[test]
        fn gives_the_next_body_back(old in value(), by in value(), n in 0usize..1000) {
            let next = touched(&old, &by, n);
            if let Some(diff) = diff_of(&old, &next) {
                prop_assert_eq!(canonical_json(&with_diff(&old, &diff).unwrap()), canonical_json(&next));
            }
        }
    }
}
