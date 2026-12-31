//! Vectors, searched exactly: every one of the right length is measured, one after another where they lie. These are the
//! searches of `@cosys/penlog` and give the same digits.

use crate::columns::{of_any_kind, Among, Columns, Reading, Table};
use crate::json::by_utf16;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Metric {
    /// The straight-line distance.
    #[default]
    L2,
    /// One less the cosine. A vector of only zeros has none, and is left out.
    Cosine,
    /// The product, negated.
    Dot,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    pub id: String,
    pub distance: f64,
}

/// What is looked for: vectors at a path of a concept.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Near<'q> {
    pub concept: &'q str,
    pub path: &'q str,
    pub to: &'q [f64],
    pub metric: Metric,
}

/// Four sums side by side let the processor work ahead. Every vector is added up in this order, so devices agree to the
/// last digit.
fn sum_of<T: Copy + Into<f64>>(xs: &[T], to: &[f64], one: impl Fn(f64, f64) -> f64) -> f64 {
    let (mut sums, (xs, more), (ys, others)) = ([0.0; 4], xs.as_chunks::<4>(), to.as_chunks::<4>());
    for (x, y) in xs.iter().zip(ys) {
        for i in 0..4 {
            sums[i] += one(x[i].into(), y[i]);
        }
    }
    for (x, y) in more.iter().zip(others) {
        sums[0] += one((*x).into(), *y);
    }
    sums[0] + sums[1] + sums[2] + sums[3]
}

fn each(columns: &Columns, q: Near, f: &Among, mut found: impl FnMut(&Table, usize, f64)) -> Vec<String> {
    let Some(table) = columns.tables.get(q.concept) else { return vec![] };
    let (rows, without) = table.among(f);
    let Some(column) = table.columns.get(q.path) else { return without };
    let long = q.to.iter().fold(0.0, |n, x| n + x * x).sqrt();
    let lengths = if q.metric == Metric::Cosine { column.lengths() } else { &[] };
    of_any_kind!(&column.cells, all => for row in rows {
        let Some(run) = column.list(row).filter(|run| run.len() == q.to.len()) else { continue };
        let xs = &all[run];
        let distance = match q.metric {
            Metric::L2 => sum_of(xs, q.to, |x, y| (x - y) * (x - y)).sqrt(),
            Metric::Dot => -sum_of(xs, q.to, |x, y| x * y),
            Metric::Cosine => 1.0 - sum_of(xs, q.to, |x, y| x * y) / (lengths[row] * long),
        };
        if !distance.is_nan() {
            found(table, row, distance);
        }
    });
    without
}

fn hits(columns: &Columns, q: Near, found: Vec<(f64, usize)>) -> Vec<Hit> {
    let ids = columns.tables.get(q.concept).map_or(&[][..], |table| &table.ids);
    found.into_iter().map(|(distance, row)| Hit { id: ids[row].clone(), distance }).collect()
}

/// Every vector at most this far away, nearest first. A later record adds to them and takes none back.
pub fn within(columns: &Columns, q: Near, most: f64, f: &Among) -> Reading<Vec<Hit>> {
    let mut found = Vec::new();
    let without = each(columns, q, f, |table, row, distance| {
        if distance <= most {
            found.push(Hit { id: table.ids[row].clone(), distance });
        }
    });
    found.sort_by(|a, b| a.distance.total_cmp(&b.distance).then_with(|| by_utf16(&a.id, &b.id)));
    Reading { value: found, settled: !f.current, without }
}

/// The `k` nearest here, as held: a nearer one may still come.
pub fn nearest(columns: &Columns, q: Near, k: usize, f: &Among) -> Reading<Vec<Hit>> {
    let mut found: Vec<(f64, usize)> = Vec::new();
    let mut worst = f64::INFINITY;
    let cut = |table: &Table, found: &mut Vec<(f64, usize)>| {
        found.sort_by(|a, b| a.0.total_cmp(&b.0).then_with(|| by_utf16(&table.ids[a.1], &table.ids[b.1])));
        found.truncate(k);
    };
    let without = each(columns, q, f, |table, row, distance| {
        if distance > worst {
            return;
        }
        found.push((distance, row));
        if found.len() >= 2 * k + 64 {
            cut(table, &mut found);
            worst = found.last().map_or(f64::NEG_INFINITY, |x| x.0);
        }
    });
    if let Some(table) = columns.tables.get(q.concept) {
        cut(table, &mut found);
    }
    Reading { value: hits(columns, q, found), settled: false, without }
}
