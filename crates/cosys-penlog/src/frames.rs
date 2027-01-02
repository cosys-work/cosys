//! A list of numbers over all versions of an entity, as two tensors: the same as `frames` of `@cosys/penlog`.
//!
//! ```text
//! pool   [leaves, leaf]         each leaf once, in the narrowest kind of number that holds them all
//! index  [versions, per list]   which leaf of the pool stands at each place of each version
//! ```
//!
//! A version is `pool[index[v]]`, one gather in any tensor library, whatever came before it.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use serde_json::Value;

use crate::columns::{value_at, Cells};
use crate::diff::{base_of, changes, is_diff, Change};
use crate::log::{Content, Log, LogError, Row, Scan, State};

/// A list of numbers over the versions of an entity.
#[derive(Debug, Clone, PartialEq)]
pub struct Frames {
    /// The versions, by stamp and then by id: one for each row of the index.
    pub ids: Vec<String>,
    pub stamps: Vec<i64>,
    /// How many numbers each version has, and how many a leaf has. The last leaf is filled up with zeros.
    pub length: usize,
    pub leaf: usize,
    pub pool: Cells,
    pub index: Vec<u32>,
    /// The versions that are not here, and why: such as one whose base was redacted.
    pub without: Vec<(String, String)>,
}

impl Frames {
    /// How many leaves a version has.
    pub fn per_list(&self) -> usize {
        self.length.div_ceil(self.leaf)
    }

    /// The numbers of one version, by its place among `ids`.
    pub fn frame(&self, at: usize) -> Option<Vec<f64>> {
        (at < self.ids.len()).then(|| {
            let per = self.per_list();
            let of = |i: usize| self.pool.at(self.index[at * per + i / self.leaf] as usize * self.leaf + i % self.leaf);
            (0..self.length).map(of).collect()
        })
    }

    /// The places of the leaves that may differ between two versions. Only the index is looked at, so a leaf that changed and changed
    /// back is named too.
    pub fn changed_leaves(&self, a: usize, b: usize) -> Vec<usize> {
        let per = self.per_list();
        (0..per).filter(|i| self.index[a * per + i] != self.index[b * per + i]).collect()
    }
}

/// The leaves that come to a list of numbers as its versions are gone through.
struct Pool {
    leaf: usize,
    leaves: Vec<Vec<f64>>,
}

impl Pool {
    fn put(&mut self, was: Option<u32>, own: Vec<f64>) -> u32 {
        if let Some(was) = was.filter(|&was| self.leaves[was as usize] == own) {
            return was;
        }
        self.leaves.push(own);
        self.leaves.len() as u32 - 1
    }

    /// The row of a list, with the leaves of `like` where they are the same.
    fn row(&mut self, list: &[f64], like: Option<&Vec<u32>>) -> Vec<u32> {
        let leaves = list.chunks(self.leaf).enumerate();
        leaves.map(|(i, own)| self.put(like.map(|like| like[i]), own.to_vec())).collect()
    }

    /// `row` with other numbers in some places. `None` when they do not fit it.
    fn patched(&mut self, row: &[u32], length: usize, leaf: usize, at: &[usize], v: &[Value]) -> Option<Vec<u32>> {
        let mut fresh: BTreeMap<usize, Vec<f64>> = BTreeMap::new();
        let mut left = v;
        for place in at {
            let start = place.checked_mul(leaf).filter(|start| *start < length)?;
            let (own, rest) = left.split_at_checked(leaf.min(length - start))?;
            for (i, x) in (start..).zip(own) {
                let mine = fresh.entry(i / self.leaf).or_insert_with(|| self.leaves[row[i / self.leaf] as usize].clone());
                mine[i % self.leaf] = x.as_f64()?;
            }
            left = rest;
        }
        let mut out = row.to_vec();
        for (i, own) in fresh {
            out[i] = self.put(Some(out[i]), own);
        }
        left.is_empty().then_some(out)
    }
}

/// The versions as they are gone through.
struct Gone<'l> {
    log: &'l Log,
    path: &'l str,
    pool: Pool,
    length: Option<usize>,
}

impl Gone<'_> {
    fn whole(&mut self, state: &State, row: &Row, like: Option<&Vec<u32>>) -> Result<Result<Vec<u32>, String>, LogError> {
        let mut made = [row.clone()];
        self.log.make_whole(state, &mut made)?;
        let [Row { record, content }] = made;
        if content != Content::Open {
            return Ok(Err(match content {
                Content::Invalid(why) => why,
                _ => "what it was made of cannot be read".into(),
            }));
        }
        let list: Option<Vec<f64>> = value_at(&record.body, self.path).and_then(Value::as_array).and_then(|all| all.iter().map(Value::as_f64).collect());
        let Some(list) = list else { return Ok(Err(format!("it has no list of numbers at {}", self.path))) };
        let length = *self.length.get_or_insert(list.len());
        if list.len() != length {
            let why = format!("{} has {length} numbers in one version and {} in another, so they are no one array", self.path, list.len());
            return Err(LogError::Refused(record.id, why));
        }
        Ok(Ok(self.pool.row(&list, like)))
    }

    /// The row of a version, given the one that it was made of. No version is put together where the leaves say all.
    fn row(&mut self, state: &State, row: &Row, base: Option<&Vec<u32>>) -> Result<Result<Vec<u32>, String>, LogError> {
        let (Some(base), Some(length), true) = (base, self.length, is_diff(&row.record.body)) else { return self.whole(state, row, base) };
        let Ok(changes) = changes(&row.record.body) else { return self.whole(state, row, Some(base)) };
        let keys: Vec<&str> = self.path.split('.').collect();
        let mut out = base.clone();
        for (path, change) in &changes {
            let near = path.iter().zip(&keys).all(|(a, b)| a == b);
            match change {
                _ if !near => {}
                Change::Cells(leaf, at, v) if path.len() == keys.len() => match self.pool.patched(base, length, *leaf, at, v) {
                    Some(row) => out = row,
                    None => return self.whole(state, row, Some(base)),
                },
                // A change above or inside the list, other than of its leaves, is looked at whole.
                _ => return self.whole(state, row, Some(base)),
            }
        }
        Ok(Ok(out))
    }
}

impl Log {
    /// A list of numbers at a path of the body, over all versions of an entity, as tensors: each leaf once, and which leaves each version
    /// has. `leaf` is how many numbers a leaf has, such as 64. Versions whose lists differ in length are no one array, which is an error.
    ///
    /// # Panics
    /// When `leaf` is 0.
    pub fn frames(&self, concept: &str, entity: &str, path: &str, leaf: usize) -> Result<Frames, LogError> {
        assert!(leaf > 0, "a leaf has one number or more");
        let state = self.now()?;
        let asked = Scan { concepts: Some(vec![concept.to_owned()]), entities: Some(vec![entity.to_owned()]), ..Scan::default() };
        let versions = self.rows_written(&state, &asked, None)?;
        let held: HashMap<&str, &Row> = versions.iter().map(|row| (row.record.id.as_str(), row)).collect();
        let mut gone = Gone { log: self, path, pool: Pool { leaf, leaves: Vec::new() }, length: None };
        let mut done: HashMap<&str, Result<Vec<u32>, String>> = HashMap::new();
        for last in &versions {
            // Stamps are their writers' own, so a version can be stamped before the one it was made of.
            let mut up = Vec::new();
            let mut seen = BTreeSet::new();
            let mut next = Some(last);
            while let Some(row) = next.filter(|row| !done.contains_key(row.record.id.as_str()) && seen.insert(row.record.id.as_str())) {
                up.push(row);
                next = base_of(&row.record).and_then(|base| held.get(base).copied());
            }
            for row in up.into_iter().rev() {
                let base = base_of(&row.record).and_then(|base| done.get(base)?.as_ref().ok());
                let made = gone.row(&state, row, base)?;
                done.insert(&row.record.id, made);
            }
        }
        let mut pool = Cells::U8(Vec::new());
        for leaves in &gone.pool.leaves {
            pool.extend(leaves);
            pool.extend(&vec![0.0; leaf - leaves.len()]);
        }
        let mut out = Frames { ids: Vec::new(), stamps: Vec::new(), length: gone.length.unwrap_or(0), leaf, pool, index: Vec::new(), without: Vec::new() };
        for Row { record, .. } in &versions {
            match done.remove(record.id.as_str()).expect("gone through above") {
                Ok(row) => {
                    out.ids.push(record.id.clone());
                    out.stamps.push(record.stamp);
                    out.index.extend(row);
                }
                Err(why) => out.without.push((record.id.clone(), why)),
            }
        }
        Ok(out)
    }
}
