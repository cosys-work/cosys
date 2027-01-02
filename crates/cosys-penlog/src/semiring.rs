//! What a link, a record or an answer is worth, and how worths are joined. One walk over links and one reading of
//! provenance serve every question, and the semiring is the question: what can be reached, how far it is, in how many ways, or which
//! records say so. `paths.ts` and `provenance.ts` of `@cosys/penlog` do the same, held to `vectors/semirings.json`.
//!
//! ```
//! use cosys_penlog::semiring::{paths, Link, Shortest, Sets};
//!
//! let link = |record: &str, from: &str, to: &str, weight| Link { record: record.into(), from: from.into(), to: to.into(), weight };
//! let links = [link("r1", "x", "y", 3.0), link("r2", "y", "z", 4.0), link("r3", "x", "z", 9.0)];
//! assert_eq!(paths(&links, &["x"], None, &Shortest, |x| x.weight)?["z"], 7.0);
//! let why = paths(&links, &["x"], None, &Sets, |x| Sets::of(&x.record))?;
//! assert_eq!(why["z"], [vec!["r3".to_string()], vec!["r1".into(), "r2".into()]]);
//! # Ok::<(), String>(())
//! ```

use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet};

use crate::json::by_utf16;

/// Two ways to join values. `plus` is between choices and cares for no order, `times` is between what is needed together, and `times` spreads
/// over `plus`. `zero` changes nothing under `plus` and is what `times` makes of anything with it. `one` changes nothing under `times`.
pub trait Semiring {
    type Value: Clone + PartialEq;
    fn zero(&self) -> Self::Value;
    fn one(&self) -> Self::Value;
    /// The error is that it grows past what can be kept.
    fn plus(&self, a: &Self::Value, b: &Self::Value) -> Result<Self::Value, String>;
    fn times(&self, a: &Self::Value, b: &Self::Value) -> Result<Self::Value, String>;
}

/// Whether there is a way: or, and.
#[derive(Debug, Clone, Copy)]
pub struct Reached;
/// The least sum: how far it is, or what the cheapest way costs.
#[derive(Debug, Clone, Copy)]
pub struct Shortest;
/// The narrowest link of the widest way.
#[derive(Debug, Clone, Copy)]
pub struct Widest;
/// Products added up. With one for each record or link, how many ways there are.
#[derive(Debug, Clone, Copy)]
pub struct Total;
/// Each least set of records that is enough by itself: why-provenance. More than a thousand are refused.
#[derive(Debug, Clone, Copy)]
pub struct Sets;
/// A shortest way itself, by its records. Of two as long it is the one with fewer, then the one whose records come first.
#[derive(Debug, Clone, Copy)]
pub struct Shown;
/// Levels by number, from the most open, 0: both at once need the more closed one, and a choice only the more open. `None` is closed to all.
#[derive(Debug, Clone, Copy)]
pub struct Levels;

macro_rules! semiring {
    ($ring:ty, $value:ty, $zero:expr, $one:expr, $plus:expr, $times:expr) => {
        impl Semiring for $ring {
            type Value = $value;
            fn zero(&self) -> $value {
                $zero
            }
            fn one(&self) -> $value {
                $one
            }
            fn plus(&self, a: &$value, b: &$value) -> Result<$value, String> {
                let plus: fn(&$value, &$value) -> Result<$value, String> = $plus;
                plus(a, b)
            }
            fn times(&self, a: &$value, b: &$value) -> Result<$value, String> {
                let times: fn(&$value, &$value) -> Result<$value, String> = $times;
                times(a, b)
            }
        }
    };
}

semiring!(Reached, bool, false, true, |a, b| Ok(*a || *b), |a, b| Ok(*a && *b));
semiring!(Shortest, f64, f64::INFINITY, 0.0, |a, b| Ok(a.min(*b)), |a, b| Ok(a + b));
semiring!(Widest, f64, f64::NEG_INFINITY, f64::INFINITY, |a, b| Ok(a.max(*b)), |a, b| Ok(a.min(*b)));
semiring!(Total, f64, 0.0, 1.0, |a, b| Ok(a + b), |a, b| Ok(a * b));
semiring!(
    Levels,
    Option<u32>,
    None,
    Some(0),
    |a, b| Ok(a.iter().chain(b).min().copied()),
    |a, b| Ok(a.zip(*b).map(|(a, b)| a.max(b)))
);
semiring!(Sets, Vec<Vec<String>>, vec![], vec![vec![]], |a, b| least(a.iter().chain(b).cloned().collect()), |a, b| {
    let joined = |x: &Vec<String>, y: &Vec<String>| {
        let mut all: Vec<String> = x.iter().chain(y).cloned().collect();
        all.sort_by(|a, b| by_utf16(a, b));
        all.dedup();
        all
    };
    least(a.iter().flat_map(|x| b.iter().map(move |y| joined(x, y))).collect())
});
semiring!(
    Shown,
    Option<Route>,
    None,
    Some(Route { length: 0.0, records: vec![] }),
    |a, b| Ok(match (a, b) {
        (Some(x), Some(y)) => Some(if y.before(x) { y } else { x }.clone()),
        _ => a.as_ref().or(b.as_ref()).cloned(),
    }),
    |a, b| Ok(a.as_ref().zip(b.as_ref()).map(|(x, y)| Route {
        length: x.length + y.length,
        records: x.records.iter().chain(&y.records).cloned().collect(),
    }))
);

impl Sets {
    /// What one record is worth: the set of it alone.
    pub fn of(record: &str) -> Vec<Vec<String>> {
        vec![vec![record.to_owned()]]
    }
}

/// A way, and the records that say each of its links.
#[derive(Debug, Clone, PartialEq)]
pub struct Route {
    pub length: f64,
    pub records: Vec<String>,
}

impl Route {
    /// What one link is worth.
    pub fn of(link: &Link) -> Option<Route> {
        Some(Route { length: link.weight, records: vec![link.record.clone()] })
    }

    fn before(&self, other: &Route) -> bool {
        let by_records = || self.records.iter().zip(&other.records).map(|(a, b)| by_utf16(a, b)).find(|o| o.is_ne());
        let order = self.length.total_cmp(&other.length).then(self.records.len().cmp(&other.records.len()));
        order.then_with(|| by_records().unwrap_or(Ordering::Equal)).is_lt()
    }
}

const MOST_WAYS: usize = 1000;

/// Without those that hold another whole, each once and in one order.
fn least(mut all: Vec<Vec<String>>) -> Result<Vec<Vec<String>>, String> {
    all.sort_by(|a, b| a.len().cmp(&b.len()).then_with(|| by_utf16(&a.join("\n"), &b.join("\n"))));
    let mut out: Vec<Vec<String>> = vec![];
    for x in all {
        let has: HashSet<&String> = x.iter().collect();
        if !out.iter().any(|y| y.iter().all(|id| has.contains(id))) {
            out.push(x);
        }
    }
    if out.len() > MOST_WAYS {
        return Err(format!("there are more than {MOST_WAYS} ways; ask for the ROUTE, or for fewer links"));
    }
    Ok(out)
}

/// One link, and the record that says so.
#[derive(Debug, Clone, PartialEq)]
pub struct Link {
    pub record: String,
    pub from: String,
    pub to: String,
    pub weight: f64,
}

/// What every place that can be reached is worth. The places it starts from are among them, at the worth of a way with no links. `most` is how many
/// links a way may have. The error is that a way goes round and is worth more at each turn, as with a length below zero.
pub fn paths<R: Semiring>(
    links: &[Link],
    from: &[&str],
    most: Option<usize>,
    ring: &R,
    of: impl Fn(&Link) -> R::Value,
) -> Result<BTreeMap<String, R::Value>, String> {
    let mut by: HashMap<&str, Vec<&Link>> = HashMap::new();
    for link in links {
        by.entry(&link.from).or_default().push(link);
    }
    // Numbers are added in one order, so devices that hold the same records get the same digits.
    for row in by.values_mut() {
        row.sort_by(|a, b| by_utf16(&a.record, &b.record).then_with(|| by_utf16(&a.to, &b.to)));
    }
    let mut worth: HashMap<&str, R::Value> = from.iter().map(|&place| (place, ring.one())).collect();
    let mut last: Vec<(&str, R::Value)> = worth.iter().map(|(place, one)| (*place, one.clone())).collect();
    let mut step = 0;
    while !last.is_empty() && most.is_none_or(|most| step < most) {
        // A way that visits no place twice has fewer links than there are places.
        if most.is_none() && step >= worth.len() {
            return Err("a path goes round, and is worth more at each turn".into());
        }
        last.sort_by(|(a, _), (b, _)| by_utf16(a, b));
        let mut next: HashMap<&str, R::Value> = HashMap::new();
        for (place, so_far) in &last {
            for link in by.get(place).into_iter().flatten() {
                let one = ring.times(so_far, &of(link))?;
                let now = next.get(link.to.as_str()).map_or(Ok(one.clone()), |had| ring.plus(had, &one))?;
                next.insert(&link.to, now);
            }
        }
        last = vec![];
        for (place, more) in next {
            let had = worth.get(place).cloned().unwrap_or_else(|| ring.zero());
            let now = ring.plus(&had, &more)?;
            if had != now {
                worth.insert(place, now);
                last.push((place, more));
            }
        }
        step += 1;
    }
    Ok(worth.into_iter().map(|(place, worth)| (place.to_owned(), worth)).collect())
}

/// One way to derive a row: the records joined to make it, and how many times it gives the row. All ways to one row are its provenance
/// polynomial.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Derivation {
    pub records: Vec<String>,
    pub times: u64,
}

/// What a row is worth, by what each of its records is.
pub fn read_as<R: Semiring>(ways: &[Derivation], ring: &R, of: impl Fn(&str) -> R::Value) -> Result<R::Value, String> {
    ways.iter().try_fold(ring.zero(), |all, way| {
        let one = way.records.iter().try_fold(ring.one(), |so_far, id| ring.times(&so_far, &of(id)))?;
        ring.plus(&all, &often(ring, one, way.times)?)
    })
}

/// `x` added to itself until there are `n` of it.
fn often<R: Semiring>(ring: &R, x: R::Value, n: u64) -> Result<R::Value, String> {
    let (mut out, mut left, mut power) = (ring.zero(), n, x);
    while left > 0 {
        if left % 2 == 1 {
            out = ring.plus(&out, &power)?;
        }
        left /= 2;
        if left > 0 {
            power = ring.plus(&power, &power)?;
        }
    }
    Ok(out)
}
