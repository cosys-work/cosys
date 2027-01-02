//! Tiles: records of one concept in bytes that never change, named by their SHA-256.
//!
//! What is sealed, the hash of its key and the signature are columns of bytes. Those are all the columns there are
//! here: a tile that has others, from a log that is not sealed, is refused rather than half read.

use std::collections::{HashMap, HashSet};

use cbor_core::Value as Cbor;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::json::{by_utf16, canonical_json, is_deep};
use crate::record::{stamp, Record, Relation};
use crate::signed::{base64, bytes_of, hex, unhex_all};

const VERSION: &str = "penlog-tile/2";

/// The columns, in the order of their paths, and whether the body has them as base64. Else it is hex.
const COLUMNS: [(&str, bool); 3] = [("@sealed", true), ("key", false), ("signature", true)];

/// Why bytes are not a tile, or records do not make one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TileError {
    /// The bytes are not a tile of this version.
    NotATile,
    /// It has columns that only a log that is not sealed writes.
    Columns,
    /// A tile holds records of one concept, each once, and at least one.
    Records,
}

impl std::fmt::Display for TileError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            TileError::NotATile => "not a penlog-tile/2",
            TileError::Columns => "the tile has columns that a sealed log does not write",
            TileError::Records => "a tile holds records of one concept, each once",
        })
    }
}

impl std::error::Error for TileError {}

/// Some records of one concept, and the bytes that hold them.
#[derive(Debug, Clone, PartialEq)]
pub struct Tile {
    pub id: String,
    pub bytes: Vec<u8>,
    pub records: Vec<Record>,
}

impl Tile {
    /// About how much memory it takes, with its records read. That is several times its bytes.
    pub(crate) fn memory(&self) -> usize {
        /// What a piece of memory costs beside what is in it.
        const EACH: usize = 16;
        fn text(x: &str) -> usize {
            x.len() + EACH
        }
        fn value(x: &Value) -> usize {
            match x {
                Value::String(x) => text(x),
                Value::Array(all) => all.iter().map(value).sum::<usize>() + all.len() * size_of::<Value>() + EACH,
                // A map is made of nodes with room for 11, which are more than half full once there are several.
                Value::Object(all) => {
                    all.iter().map(|(k, v)| text(k) + value(v)).sum::<usize>()
                        + all.len().div_ceil(8) * (11 * size_of::<(String, Value)>() + EACH)
                }
                _ => 0,
            }
        }
        let record = |r: &Record| {
            let refs: usize = r.refs.iter().map(|x| size_of::<Relation>() + text(&x.role) + text(&x.target)).sum();
            size_of::<Record>() + text(&r.id) + text(&r.concept) + text(&r.author) + text(&r.entity) + refs + value(&r.body)
        };
        self.bytes.len() + self.records.iter().map(record).sum::<usize>()
    }

    /// Packs records, in the order of their stamps and ids. The same records give the same bytes.
    pub fn pack(mut records: Vec<Record>) -> Result<Tile, TileError> {
        let concept = records.first().ok_or(TileError::Records)?.concept.clone();
        records.sort_by(|a, b| a.stamp.cmp(&b.stamp).then_with(|| by_utf16(&a.id, &b.id)));
        if records.iter().any(|r| r.concept != concept) || !each_once(&records) {
            return Err(TileError::Records);
        }
        if records.iter().any(|r| stamp(r.stamp as f64) != Some(r.stamp)) {
            return Err(TileError::Records);
        }
        let stamps: Vec<u8> = records.iter().flat_map(|r| (r.stamp as f64).to_le_bytes()).collect();
        let refs: Vec<&Relation> = records.iter().flat_map(|r| &r.refs).collect();
        let mut rest: Vec<Value> = records.iter().map(|r| r.body.clone()).collect();
        let columns = COLUMNS.iter().filter_map(|(path, base64)| column(path, *base64, &mut rest)).collect();
        let bytes = Cbor::Array(vec![
            Cbor::from(VERSION.to_owned()),
            Cbor::from(concept),
            Cbor::from(records.len() as u64),
            Cbor::from(stamps),
            names(records.iter().map(|r| r.id.as_str()).collect()),
            repeated(records.iter().map(|r| r.author.as_str())),
            repeated(records.iter().map(|r| r.entity.as_str())),
            Cbor::Array(vec![
                ends(records.iter().map(|r| r.refs.len())),
                repeated(refs.iter().map(|r| r.role.as_str())),
                names(refs.iter().map(|r| r.target.as_str()).collect()),
            ]),
            Cbor::Array(columns),
            Cbor::from(canonical_json(&Value::Array(rest))),
        ])
        .encode();
        Ok(Tile { id: hex(&Sha256::digest(&bytes)), bytes, records })
    }

    /// Reads a tile. Its records are not checked here: each has still to pass `check`.
    pub fn read(bytes: &[u8]) -> Result<Tile, TileError> {
        let item = Cbor::decode_owned(bytes).map_err(|_| TileError::NotATile)?;
        let Cbor::Array(parts) = item else { return Err(TileError::NotATile) };
        let text = |i: usize| parts.get(i).and_then(|p| p.as_str().ok()).ok_or(TileError::NotATile);
        if parts.len() != 10 || text(0)? != VERSION {
            return Err(TileError::NotATile);
        }
        let count = parts[2].to_u32().map_err(|_| TileError::NotATile)? as usize;
        let mut bodies = match serde_json::from_str(text(9)?) {
            Ok(Value::Array(items)) if items.len() == count => items,
            _ => return Err(TileError::NotATile),
        };
        let Cbor::Array(columns) = &parts[8] else { return Err(TileError::NotATile) };
        for column in columns {
            read_column(column, &mut bodies)?;
        }
        let stamps = parts[3].as_bytes().map_err(|_| TileError::NotATile)?;
        if count.checked_mul(8) != Some(stamps.len()) {
            return Err(TileError::NotATile);
        }
        let concept = text(1)?;
        let read = || {
            let ids = read_names(&parts[4], Some(count))?;
            let refs = read_refs(&parts[7], count)?;
            let named = ids.into_iter().zip(read_repeated(&parts[5], count)?).zip(read_repeated(&parts[6], count)?);
            stamps
                .as_chunks::<8>()
                .0
                .iter()
                .zip(named)
                .zip(refs)
                .zip(bodies)
                .map(|(((at, ((id, author), entity)), refs), body)| {
                    let stamp = stamp(f64::from_le_bytes(*at))?;
                    Some(Record { id, concept: concept.to_owned(), author, stamp, entity, refs, body })
                })
                .collect::<Option<Vec<_>>>()
        };
        let records = read().ok_or(TileError::NotATile)?;
        if records.is_empty() || !each_once(&records) {
            return Err(TileError::Records);
        }
        if records.iter().any(|r| is_deep(&r.body)) {
            return Err(TileError::NotATile);
        }
        Ok(Tile { id: hex(&Sha256::digest(bytes)), bytes: bytes.to_vec(), records })
    }
}

fn each_once(records: &[Record]) -> bool {
    let mut seen = HashSet::new();
    records.iter().all(|r| seen.insert(r.id.as_str()))
}

/// About how many bytes a record takes in a tile, given the length of its text, as `@cosys/penlog` counts it.
pub(crate) fn size_in(text: usize, record: &Record) -> usize {
    let saved = COLUMNS.iter().filter_map(|(path, base64)| {
        let v = record.body.as_object()?.get(*path)?.as_str()?;
        Some(if *base64 { v.len() >> 2 } else { v.len() >> 1 })
    });
    text.saturating_sub(64 + saved.sum::<usize>()).max(1)
}

fn whole(xs: impl Iterator<Item = usize>) -> Cbor<'static> {
    Cbor::from(xs.flat_map(|x| (x as u32).to_le_bytes()).collect::<Vec<u8>>())
}

/// Where each of these runs ends when one follows the other.
fn ends(lengths: impl Iterator<Item = usize>) -> Cbor<'static> {
    whole(lengths.scan(0, |at, n| {
        *at += n;
        Some(*at)
    }))
}

/// Ids: 32 bytes each when all are hashes, and else their text.
fn names(xs: Vec<&str>) -> Cbor<'static> {
    let hashes: Option<Vec<Vec<u8>>> = xs.iter().map(|x| unhex_all(x).filter(|b| b.len() == 32)).collect();
    match hashes {
        Some(all) => Cbor::from(all.concat()),
        None => Cbor::from(canonical_json(&xs.into())),
    }
}

/// Texts that repeat: each once, in the order they are first met, and the place of every one.
fn repeated<'a>(xs: impl Iterator<Item = &'a str>) -> Cbor<'static> {
    let (mut once, mut at) = (Vec::new(), HashMap::new());
    let places: Vec<usize> = xs
        .map(|x| {
            *at.entry(x).or_insert_with(|| {
                once.push(x);
                once.len() - 1
            })
        })
        .collect();
    // One text for all needs no places.
    let places = if once.len() > 1 { places } else { vec![] };
    Cbor::Array(vec![names(once), whole(places.into_iter())])
}

/// Takes the bytes at a path out of the bodies that have them there.
fn column(path: &str, base64: bool, bodies: &mut [Value]) -> Option<Cbor<'static>> {
    let mut bits = vec![0u8; bodies.len().div_ceil(8)];
    let mut held: Vec<Vec<u8>> = Vec::new();
    for (at, body) in bodies.iter_mut().enumerate() {
        let Some(map) = body.as_object_mut() else { continue };
        let read = |v: &Value| if base64 { bytes_of(v) } else { v.as_str().and_then(unhex_all) };
        let Some(bytes) = map.get(path).and_then(read) else { continue };
        map.remove(path);
        bits[at >> 3] |= 1 << (at & 7);
        held.push(bytes);
    }
    let run = Cbor::Array(vec![ends(held.iter().map(Vec::len)), Cbor::from(held.concat())]);
    let kind = if base64 { "base64" } else { "hex" };
    let parts = vec![Cbor::from(path.to_owned()), Cbor::from(bits), Cbor::from(kind.to_owned()), Cbor::from(1u64), run];
    (!held.is_empty()).then_some(Cbor::Array(parts))
}

fn read_column(column: &Cbor, bodies: &mut [Value]) -> Result<(), TileError> {
    let Cbor::Array(parts) = column else { return Err(TileError::NotATile) };
    let [path, bits, kind, _, data] = parts.as_slice() else { return Err(TileError::NotATile) };
    let (path, kind) = (path.as_str().map_err(|_| TileError::NotATile)?, kind.as_str().map_err(|_| TileError::NotATile)?);
    if !COLUMNS.contains(&(path, kind == "base64")) || !["base64", "hex"].contains(&kind) {
        return Err(TileError::Columns);
    }
    let mut read = || {
        let (bits, Cbor::Array(run)) = (bits.as_bytes().ok()?, data) else { return None };
        let [ends, all] = run.as_slice() else { return None };
        let all = all.as_bytes().ok()?;
        let rows: Vec<usize> = (0..bodies.len()).filter(|at| bits.get(at >> 3).is_some_and(|b| b >> (at & 7) & 1 == 1)).collect();
        let runs = read_ends(ends, rows.len(), all.len())?;
        for (at, (from, to)) in rows.into_iter().zip(runs) {
            let text = if kind == "hex" { hex(&all[from..to]) } else { base64(&all[from..to]) };
            // A second value at the path would be one that nobody sees.
            if bodies[at].as_object_mut()?.insert(path.to_owned(), text.into()).is_some() {
                return None;
            }
        }
        (bits.len() == bodies.len().div_ceil(8)).then_some(())
    };
    read().ok_or(TileError::NotATile)
}

fn read_whole(item: &Cbor, count: usize) -> Option<Vec<usize>> {
    let (all, []) = item.as_bytes().ok()?.as_chunks::<4>() else { return None };
    (all.len() == count).then(|| all.iter().map(|b| u32::from_le_bytes(*b) as usize).collect())
}

/// Where each of `count` runs begins and ends. None ends before the one ahead of it, and the last ends at `last`.
fn read_ends(item: &Cbor, count: usize, last: usize) -> Option<Vec<(usize, usize)>> {
    let ends = read_whole(item, count)?;
    let begins = std::iter::once(0).chain(ends.iter().copied());
    let runs: Vec<_> = begins.zip(ends.iter().copied()).collect();
    (ends.last().copied().unwrap_or(0) == last && runs.iter().all(|(a, b)| a <= b)).then_some(runs)
}

fn read_names(item: &Cbor, count: Option<usize>) -> Option<Vec<String>> {
    let names: Vec<String> = match item.as_bytes() {
        Ok(bytes) => {
            let (all, []) = bytes.as_chunks::<32>() else { return None };
            all.iter().map(|b| hex(b)).collect()
        }
        Err(_) => serde_json::from_str(item.as_str().ok()?).ok()?,
    };
    (count.is_none_or(|n| names.len() == n)).then_some(names)
}

fn read_repeated(item: &Cbor, count: usize) -> Option<Vec<String>> {
    let Cbor::Array(parts) = item else { return None };
    let [once, places] = parts.as_slice() else { return None };
    let once = read_names(once, None)?;
    if once.len() > 1 {
        return read_whole(places, count)?.into_iter().map(|at| once.get(at).cloned()).collect();
    }
    read_whole(places, 0)?;
    (0..count).map(|_| once.first().cloned()).collect()
}

fn read_refs(item: &Cbor, count: usize) -> Option<Vec<Vec<Relation>>> {
    let Cbor::Array(parts) = item else { return None };
    let [ends, roles, targets] = parts.as_slice() else { return None };
    let targets = read_names(targets, None)?;
    let runs = read_ends(ends, count, targets.len())?;
    let mut all = read_repeated(roles, targets.len())?.into_iter().zip(targets).map(|(role, target)| Relation { role, target });
    Some(runs.into_iter().map(|(from, to)| all.by_ref().take(to - from).collect()).collect())
}
