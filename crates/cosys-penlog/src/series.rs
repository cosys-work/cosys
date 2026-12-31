//! Time series: a number in the records of a concept, followed along their stamps. A record may
//! hold one number, or a stretch of them at an even step, and every reader here takes both alike.
//!
//! These are the readers of `@cosys/penlog` and give the same digits. Points and buckets are settled: a record that
//! comes late can only add to them, or widen a bound. A mean, a percentile and a latest value are as held.

use std::collections::BTreeMap;

use crate::columns::{of_any_kind, Among, Columns, Reading, Table};
use crate::json::by_utf16;

/// The time from one number of a stretch to the next, in the units of the stamps.
#[derive(Debug, Clone, PartialEq)]
pub enum Step {
    Every(f64),
    /// The path that says it in the body.
    Path(String),
}

/// The numbers to follow. The last number of a stretch is of its record's stamp, since it is recorded when it ends.
#[derive(Debug, Clone, PartialEq)]
pub struct Series {
    pub concept: String,
    pub path: String,
    /// Without it a list is passed over.
    pub step: Option<Step>,
}

impl Series {
    /// One number in each record.
    pub fn numbers(concept: &str, path: &str) -> Series {
        Series { concept: concept.to_owned(), path: path.to_owned(), step: None }
    }
    /// Stretches of numbers, or single ones, with the path of their step.
    pub fn stretches(concept: &str, path: &str, step: &str) -> Series {
        Series { step: Some(Step::Path(step.to_owned())), ..Series::numbers(concept, path) }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Point {
    pub id: String,
    /// Its place in the stretch, from 0, when the record holds one.
    pub place: Option<usize>,
    pub entity: String,
    pub at: f64,
    pub value: f64,
}

/// A stretch of time that has a number, as bounds: at least this many, a least at most this, a greatest at least this.
#[derive(Debug, Clone, PartialEq)]
pub struct Bucket {
    /// Where it begins.
    pub at: f64,
    pub count: usize,
    pub least: f64,
    pub greatest: f64,
}

/// A bucket with everything a chart needs.
#[derive(Debug, Clone, PartialEq)]
pub struct Window {
    pub at: f64,
    pub count: usize,
    pub least: f64,
    pub greatest: f64,
    pub sum: f64,
    pub mean: f64,
    pub first: f64,
    pub last: f64,
    /// The standard deviation of these values, zero for one of them.
    pub deviation: f64,
    /// For each percentile asked for, the smallest value that at least that share does not exceed.
    pub percentiles: Vec<f64>,
}

/// How time is cut into buckets.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Every {
    /// Their length, above zero, in the units of the stamps.
    pub length: f64,
    /// How far local time is ahead of the stamps, so that a day begins at local midnight.
    pub offset: f64,
}

impl Every {
    pub fn new(length: f64) -> Every {
        Every { length, offset: 0.0 }
    }
    fn begins(&self, at: f64) -> f64 {
        ((at + self.offset) / self.length).floor() * self.length - self.offset + 0.0
    }
}

/// Tells `found` every number of a record that is of the time asked for. The place is `None` when it is no list.
pub(crate) fn each_number(
    table: &Table,
    row: usize,
    path: &str,
    step: Option<&Step>,
    (from, to): (f64, f64),
    mut found: impl FnMut(f64, f64, Option<usize>),
) {
    let Some(column) = table.columns.get(path) else {
        // The stamps are a series too, such as for how often something was recorded.
        if let Some(value) = table.number(row, path).filter(|x| (from..=to).contains(x)) {
            found(value, value, None);
        }
        return;
    };
    let stamp = table.stamps[row] as f64;
    let Some(run) = column.list(row) else {
        if let Some(value) = table.number(row, path).filter(|_| (from..=to).contains(&stamp)) {
            found(stamp, value, None);
        }
        return;
    };
    let every = match step {
        None => return,
        Some(Step::Every(x)) => Some(*x),
        Some(Step::Path(path)) => table.number(row, path),
    };
    let Some(every) = every.filter(|x| *x > 0.0 && x.is_finite()) else { return };
    let last = run.len() - 1;
    // One place more on either side, and the time decides, since a step may have a fraction.
    let first = (last as f64 - (stamp - from) / every).floor().max(1.0) as usize - 1;
    let end = ((last as f64 - (stamp - to) / every).ceil() + 1.0).min(last as f64);
    if end < 0.0 {
        return;
    }
    of_any_kind!(&column.cells, all => {
        let cells = &all[run];
        for (i, cell) in cells.iter().enumerate().take(end as usize + 1).skip(first) {
            let at = stamp - (last - i) as f64 * every;
            if (from..=to).contains(&at) {
                found(at, f64::from(*cell), Some(i));
            }
        }
    });
}

/// Every number of these records, with its row, and the records that could not be read.
fn each(columns: &Columns, s: &Series, f: &Among, mut found: impl FnMut(&Table, usize, f64, f64, Option<usize>)) -> Vec<String> {
    let Some(table) = columns.tables.get(&s.concept) else { return vec![] };
    let to = f.to.into_iter().chain(f.as_of.map(|x| x as f64)).fold(f64::INFINITY, f64::min);
    // A stretch that ends later may have begun by then.
    let (rows, without) = table.among(&Among { to: f.to.filter(|_| s.step.is_none()), ..f.clone() });
    for row in rows {
        each_number(table, row, &s.path, s.step.as_ref(), (f.from.unwrap_or(f64::NEG_INFINITY), to), |at, value, place| {
            found(table, row, at, value, place);
        });
    }
    without
}

fn point(table: &Table, row: usize, at: f64, value: f64, place: Option<usize>) -> Point {
    Point { id: table.ids[row].clone(), place, entity: table.entity(row).to_owned(), at, value }
}

/// Where a number is: its time, and among those of one time its record and its place.
type Place<'t> = (f64, &'t str, usize);
fn before(a: &Place, b: &Place) -> bool {
    a.0.total_cmp(&b.0).then_with(|| by_utf16(a.1, b.1)).then(a.2.cmp(&b.2)).is_lt()
}

/// Every value, oldest first.
pub fn points(columns: &Columns, s: &Series, f: &Among) -> Reading<Vec<Point>> {
    let mut value = Vec::new();
    let without = each(columns, s, f, |table, row, at, x, place| value.push(point(table, row, at, x, place)));
    value.sort_by(|a, b| a.at.total_cmp(&b.at).then_with(|| by_utf16(&a.id, &b.id)).then(a.place.cmp(&b.place)));
    Reading { value, settled: !f.current, without }
}

/// One bucket for each stretch of time that has a number.
pub fn buckets(columns: &Columns, s: &Series, f: &Among, every: Every) -> Reading<Vec<Bucket>> {
    let mut found: BTreeMap<Time, Bucket> = BTreeMap::new();
    let without = each(columns, s, f, |_, _, at, x, _| {
        let at = every.begins(at);
        let b = found.entry(Time(at)).or_insert(Bucket { at, count: 0, least: x, greatest: x });
        b.count += 1;
        b.least = b.least.min(x);
        b.greatest = b.greatest.max(x);
    });
    Reading { value: found.into_values().collect(), settled: !f.current, without }
}

/// A time in order.
#[derive(PartialEq)]
struct Time(f64);
impl Eq for Time {}
impl Ord for Time {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.0.total_cmp(&other.0)
    }
}
impl PartialOrd for Time {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

/// Smallest first, so that devices that hold the same records add up to the same last digit.
fn sorted(mut xs: Vec<f64>) -> Vec<f64> {
    xs.sort_unstable_by(f64::total_cmp);
    xs
}
/// The sum, from the first on, as JavaScript adds them.
fn total(xs: &[f64]) -> f64 {
    xs.iter().fold(0.0, |a, b| a + b)
}

/// What each bucket holds, as held. Each percentile is above 0 and at most 100.
pub fn windows(columns: &Columns, s: &Series, f: &Among, every: Every, percentiles: &[f64]) -> Reading<Vec<Window>> {
    struct Group {
        values: Vec<f64>,
        /// By time, record and place, with the value.
        first: (f64, usize, usize, f64),
        last: (f64, usize, usize, f64),
    }
    let mut found: BTreeMap<Time, Group> = BTreeMap::new();
    let without = each(columns, s, f, |table, row, at, x, place| {
        let here = (at, row, place.unwrap_or(0), x);
        let id = |p: (f64, usize, usize, f64)| (p.0, table.ids[p.1].as_str(), p.2);
        let group = found.entry(Time(every.begins(at))).or_insert(Group { values: vec![], first: here, last: here });
        group.values.push(x);
        if before(&id(here), &id(group.first)) {
            group.first = here;
        }
        if before(&id(group.last), &id(here)) {
            group.last = here;
        }
    });
    let window = |(Time(at), Group { values, first, last }): (Time, Group)| {
        let values = sorted(values);
        let count = values.len();
        let sum = total(&values);
        let mean = sum / count as f64;
        let spread = sorted(values.iter().map(|x| (x - mean) * (x - mean)).collect());
        let share = |p: &f64| values[((p * count as f64 / 100.0).ceil() as usize).clamp(1, count) - 1];
        Window {
            at,
            count,
            least: values[0],
            greatest: values[count - 1],
            sum,
            mean,
            first: first.3,
            last: last.3,
            deviation: (total(&spread) / count as f64).sqrt(),
            percentiles: percentiles.iter().map(share).collect(),
        }
    };
    Reading { value: found.into_iter().map(window).collect(), settled: false, without }
}

/// The last value of each entity, in the order of their names, as held.
pub fn latest(columns: &Columns, s: &Series, f: &Among) -> Reading<Vec<Point>> {
    let Reading { value, without, .. } = points(columns, s, f);
    let mut last: BTreeMap<String, Point> = BTreeMap::new();
    for p in value {
        last.insert(p.entity.clone(), p);
    }
    let mut value: Vec<Point> = last.into_values().collect();
    value.sort_by(|a, b| by_utf16(&a.entity, &b.entity));
    Reading { value, settled: false, without }
}
