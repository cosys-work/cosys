//! Comparing sets too large to send, such as the records that two devices hold. It asks another
//! device about its set, in three steps, each taken only when the one before did not settle it:
//!
//! 1. One hash over each set tells whether they are the same.
//! 2. When much differs, each side sends a Bloom filter of its set, about ten bits for an id. An id the filter
//!    does not know is certainly missing there. One it knows may still be missing, about once in a hundred.
//! 3. Ranges of ids are compared by their hashes, and only those that differ are split. This finds exactly what
//!    is left, so a filter's mistake never stands.
//!
//! Neither set may change while it is compared, which holds for a `LargeSet` and for a snapshot's ids.

use std::collections::BTreeSet;

use sha2::{Digest, Sha256};

use crate::signed::hex;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LargeSetHead {
    pub size: usize,
    /// One hash over the whole set.
    pub digest: String,
}

/// What a set holds of the ids whose hashes begin alike.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LargeSetRange {
    pub count: usize,
    pub digest: String,
}

/// Another device's set. The app carries the questions and answers, and decides who may ask.
pub trait LargeSetSource {
    fn head(&self) -> Result<LargeSetHead, String>;
    /// The ids that a filter certainly does not know, and a filter of this set.
    fn unknown_to(&self, filter: &[u8]) -> Result<(Vec<String>, Vec<u8>), String>;
    /// What is held under each beginning of a hash, in the order asked.
    fn ranges(&self, beginnings: &[String]) -> Result<Vec<LargeSetRange>, String>;
    /// The ids under each beginning, which is asked only of ranges that differ and hold few.
    fn ids_under(&self, beginnings: &[String]) -> Result<Vec<Vec<String>>, String>;
}

/// What each of two sets has that the other lacks.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LargeSetDifference {
    pub mine: BTreeSet<String>,
    pub theirs: BTreeSet<String>,
}

/// How one set stands to another: `Apart` when each holds something that the other lacks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Order {
    Same,
    Contains,
    Within,
    Apart,
}

/// A range with no more ids than this is not split, and its ids are asked for.
const FEW: usize = 32;
/// Ranges asked about at once.
const ASKED: usize = 256;
const BITS: usize = 10;
const HASHES: u64 = 7;

/// A set of ids made ready to be compared. Another device may ask it questions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LargeSet(Vec<(String, String)>);

impl<S: Into<String>> FromIterator<S> for LargeSet {
    fn from_iter<I: IntoIterator<Item = S>>(ids: I) -> Self {
        let items: BTreeSet<(String, String)> = ids.into_iter().map(Into::into).map(|id| (hash(&id), id)).collect();
        LargeSet(items.into_iter().collect())
    }
}

fn hash(id: &str) -> String {
    hex(&Sha256::digest(id))
}

/// The places of an id in a filter, taken from its hash.
fn places(hash: &str, bits: usize) -> impl Iterator<Item = usize> + use<> {
    let part = |from: usize| u64::from_str_radix(&hash[from..from + 8], 16).expect("a hash is hex");
    // An odd step, so that the places of one id are not all the same one.
    let (start, step) = (part(32), part(40) | 1);
    (0..HASHES).map(move |i| ((start + i * step) % bits as u64) as usize)
}

impl LargeSet {
    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn contains(&self, id: &str) -> bool {
        self.0.binary_search_by(|(held, _)| held.as_str().cmp(&hash(id))).is_ok()
    }

    fn filter(&self) -> Vec<u8> {
        let mut out = vec![0; (self.len() * BITS).div_ceil(8) + 1];
        let bits = out.len() * 8;
        for at in self.0.iter().flat_map(|(hash, _)| places(hash, bits)) {
            out[at / 8] |= 1 << (at % 8);
        }
        out
    }

    fn not_in(&self, filter: &[u8]) -> Result<Vec<String>, String> {
        if filter.is_empty() {
            return Err("a filter has at least one byte".into());
        }
        let knows = |hash: &str| places(hash, filter.len() * 8).all(|at| filter[at / 8] & (1 << (at % 8)) != 0);
        Ok(self.0.iter().filter(|(hash, _)| !knows(hash)).map(|(_, id)| id.clone()).collect())
    }

    fn within(&self, beginning: &str) -> &[(String, String)] {
        let from = self.0.partition_point(|(hash, _)| hash.as_str() < beginning);
        let count = self.0[from..].partition_point(|(hash, _)| hash.starts_with(beginning));
        &self.0[from..from + count]
    }

    fn range(&self, beginning: &str) -> (usize, String) {
        let items = self.within(beginning);
        let mut all = Sha256::new();
        items.iter().for_each(|(hash, _)| all.update(hash));
        (items.len(), hex(&all.finalize()))
    }
}

impl LargeSetSource for LargeSet {
    fn head(&self) -> Result<LargeSetHead, String> {
        let (size, digest) = self.range("");
        Ok(LargeSetHead { size, digest })
    }

    fn unknown_to(&self, filter: &[u8]) -> Result<(Vec<String>, Vec<u8>), String> {
        Ok((self.not_in(filter)?, self.filter()))
    }

    fn ranges(&self, beginnings: &[String]) -> Result<Vec<LargeSetRange>, String> {
        check_asked(beginnings)?;
        let answer = |(count, digest)| LargeSetRange { count, digest };
        Ok(beginnings.iter().map(|x| answer(self.range(x))).collect())
    }

    fn ids_under(&self, beginnings: &[String]) -> Result<Vec<Vec<String>>, String> {
        check_asked(beginnings)?;
        if beginnings.iter().any(|x| self.within(x).len() > FEW) {
            return Err(format!("ask for ids only where there are at most {FEW}"));
        }
        Ok(beginnings.iter().map(|x| self.within(x).iter().map(|(_, id)| id.clone()).collect()).collect())
    }
}

fn check_asked(beginnings: &[String]) -> Result<(), String> {
    let fits = |x: &String| x.len() <= 64 && x.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    if beginnings.len() > ASKED || !beginnings.iter().all(fits) {
        return Err(format!("ask about at most {ASKED} beginnings of hashes"));
    }
    Ok(())
}

/// Asks in parts, since a source answers only so much at once.
fn ask_all<T>(beginnings: &[String], ask: impl Fn(&[String]) -> Result<Vec<T>, String>) -> Result<Vec<T>, String> {
    let mut out = Vec::new();
    for some in beginnings.chunks(ASKED) {
        let answers = ask(some)?;
        if answers.len() != some.len() {
            return Err("not every range was answered".into());
        }
        out.extend(answers);
    }
    Ok(out)
}

/// The ranges in which the other side's set is not what it is thought to be.
fn differing(source: &dyn LargeSetSource, size: usize, thought: &LargeSet, asked: Vec<String>) -> Result<Vec<(String, LargeSetRange)>, String> {
    let ranges = ask_all(&asked, |some| source.ranges(some))?;
    // Without this, a source that makes up its answers could keep this going for ever.
    if ranges.iter().fold(0usize, |n, range| n.saturating_add(range.count)) > size {
        return Err("the ranges hold more than the set does".into());
    }
    Ok(asked.into_iter().zip(ranges).filter(|(beginning, range)| range.digest != thought.range(beginning).1).collect())
}

/// Looks for what differs, until all of it is found or `enough` is.
fn search(mine: &LargeSet, source: &dyn LargeSetSource, enough: fn(&LargeSetDifference) -> bool) -> Result<LargeSetDifference, String> {
    let mut found = LargeSetDifference::default();
    let head = source.head()?;
    if head.digest == mine.range("").1 {
        return Ok(found);
    }
    let large = head.size.max(mine.len()) > FEW * 16;
    let start: Vec<String> = if large { (0..256).map(|n| format!("{n:02x}")).collect() } else { vec![String::new()] };
    // What the other side is thought to hold: this set, put right by what was found.
    let mut thought = mine.clone();
    let mut open = differing(source, head.size, &thought, start.clone())?;
    if large && open.len() > start.len() / 2 {
        let (unknown, filter) = source.unknown_to(&mine.filter())?;
        found.theirs = unknown.into_iter().filter(|id| !mine.contains(id)).collect();
        found.mine = mine.not_in(&filter)?.into_iter().collect();
        if enough(&found) {
            return Ok(found);
        }
        let kept = mine.0.iter().map(|(_, id)| id).filter(|id| !found.mine.contains(*id));
        thought = kept.chain(&found.theirs).cloned().collect();
        open = differing(source, head.size, &thought, start)?;
    }
    while !open.is_empty() {
        if open.iter().any(|(beginning, range)| range.count > FEW && beginning.len() == 64) {
            return Err("one hash was said to stand for many ids".into());
        }
        let (few, many): (Vec<_>, Vec<_>) = open.into_iter().partition(|(_, range)| range.count <= FEW);
        let few: Vec<String> = few.into_iter().map(|(beginning, _)| beginning).collect();
        let next: Vec<String> = many.iter().flat_map(|(beginning, _)| (0..16).map(move |n| format!("{beginning}{n:x}"))).collect();
        for (beginning, ids) in few.iter().zip(ask_all(&few, |some| source.ids_under(some))?) {
            let there: BTreeSet<String> = ids.into_iter().collect();
            for (_, id) in thought.within(beginning).iter().filter(|(_, id)| !there.contains(id)) {
                found.theirs.remove(id);
                if mine.contains(id) {
                    found.mine.insert(id.clone());
                }
            }
            for id in there {
                found.mine.remove(&id);
                if !mine.contains(&id) {
                    found.theirs.insert(id);
                }
            }
        }
        if next.is_empty() || enough(&found) {
            break;
        }
        open = differing(source, head.size, &thought, next)?;
    }
    Ok(found)
}

/// Exactly what each of two large sets has that the other lacks. It costs about what differs, and not what the
/// sets hold, once they are large. For two sets that are both here and small, compare them directly.
pub fn difference_of_large_sets(mine: &LargeSet, theirs: &dyn LargeSetSource) -> Result<LargeSetDifference, String> {
    search(mine, theirs, |_| false)
}

/// How this large set stands to another device's. It stops once they are known to be apart.
pub fn order_of_large_sets(mine: &LargeSet, theirs: &dyn LargeSetSource) -> Result<Order, String> {
    let found = search(mine, theirs, |found| !found.mine.is_empty() && !found.theirs.is_empty())?;
    Ok(match (found.mine.is_empty(), found.theirs.is_empty()) {
        (true, true) => Order::Same,
        (false, true) => Order::Contains,
        (true, false) => Order::Within,
        (false, false) => Order::Apart,
    })
}
