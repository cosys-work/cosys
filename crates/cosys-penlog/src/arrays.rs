//! Arrays of numbers kept as blocks: a record holds one, and says where its first cell lies. These are the
//! readers of `@cosys/penlog`, and give the same cells.
//!
//! A cell that no record gives, or that two records give differently, is unknown: it is `NaN`, and it is counted.
//!
//! A large block can lie in pieces beside the log, which are read in TypeScript only. Here its record is among those that an
//! answer is `without`.

use std::collections::BTreeSet;
use std::ops::Range;

use crate::columns::{of_any_kind, Among, Cells, Columns, Reading, Table};
use crate::json::by_utf16;
use crate::record::{stamp, MOST};

#[derive(Debug, Clone, PartialEq)]
pub struct Grid {
    pub concept: String,
    /// For each axis, the path of the whole number where a block begins, and the block's length.
    pub axes: Vec<(String, usize)>,
    /// The path of the cells, the last axis running fastest.
    pub cells: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Slice {
    pub shape: Vec<usize>,
    /// The last axis runs fastest. `NaN` where a cell is unknown.
    pub data: Vec<f64>,
    /// Cells no record gives. It only falls.
    pub missing: usize,
    /// Pairs of records that give one cell two values. Which holds is a choice, and nobody has signed it.
    pub contested: Vec<(String, String)>,
}

impl Slice {
    fn new(shape: Vec<usize>) -> Slice {
        let cells = shape.iter().product();
        Slice { shape, data: vec![f64::NAN; cells], missing: cells, contested: vec![] }
    }
}

/// For each axis, how far apart two neighbours on it lie.
fn strides(shape: &[usize]) -> Vec<usize> {
    let mut out = vec![1; shape.len()];
    for i in (1..shape.len()).rev() {
        out[i - 1] = out[i] * shape[i];
    }
    out
}

/// Where a block begins, when it is one: a whole number for each axis, and as many cells as they make.
pub(crate) fn starts(table: &Table, row: usize, axes: &[(String, usize)], cells: &str) -> Option<(Vec<i64>, Range<usize>)> {
    let starts = axes.iter().map(|(path, _)| table.number(row, path).and_then(stamp)).collect::<Option<Vec<_>>>()?;
    let run = table.columns.get(cells)?.list(row)?;
    (Some(run.len()) == axes.iter().try_fold(1usize, |n, x| n.checked_mul(x.1))).then_some((starts, run))
}

/// Where a block begins that fits the axes and lies in pieces, so that its cells are not here.
pub(crate) fn apart(table: &Table, row: usize, axes: &[(String, usize)], cells: &str) -> Option<Vec<i64>> {
    let starts = axes.iter().map(|(path, _)| table.number(row, path).and_then(stamp)).collect::<Option<Vec<_>>>()?;
    let shape = table.columns.get(&format!("{cells}.shape"))?;
    let sizes = shape.list(row)?.map(|at| shape.cells.at(at));
    sizes.eq(axes.iter().map(|x| x.1 as f64)).then_some(starts)
}

/// The cells of a block that lists few of them, as `sparse` of `@cosys/penlog` writes it: each with its place in the block, and
/// what all the others are when it says so. `None` when what is there is something else.
pub(crate) struct Few {
    pub(crate) starts: Vec<i64>,
    pub(crate) cells: Vec<(u64, f64)>,
    pub(crate) rest: Option<f64>,
}

pub(crate) fn few(table: &Table, row: usize, axes: &[(String, usize)], cells: &str) -> Option<Few> {
    // Not a list of no numbers, which has no column.
    let list = |name: &str| {
        let path = format!("{cells}.{name}");
        match table.columns.get(&path).and_then(|column| Some((column, column.list(row)?))) {
            Some((column, run)) => Some(run.map(|at| column.cells.at(at)).collect::<Vec<_>>()),
            None => table.value(row, &path)?.as_array()?.is_empty().then(Vec::new),
        }
    };
    let (at, v) = (list("at")?, list("v")?);
    let starts = axes.iter().map(|(path, _)| table.number(row, path).and_then(stamp)).collect::<Option<Vec<_>>>()?;
    let rest_at = format!("{cells}.rest");
    let rest = table.number(row, &rest_at);
    let size = axes.iter().try_fold(1u64, |n, x| n.checked_mul(x.1 as u64)).filter(|n| *n <= MOST as u64)?;
    let whole = at.iter().all(|x| x.trunc() == *x && *x >= 0.0 && *x < size as f64);
    let fits = at.len() == v.len() && whole && at.windows(2).all(|x| x[0] < x[1]) && (rest.is_some() || table.value(row, &rest_at).is_none());
    fits.then(|| Few { starts, cells: at.iter().map(|x| *x as u64).zip(v).collect(), rest })
}

impl Few {
    /// Calls `found` with each cell the block knows inside the box, and where in the box it is.
    fn inside(&self, axes: &[(String, usize)], ends: &[Range<i64>], mut found: impl FnMut(f64, usize)) {
        let shape: Vec<usize> = ends.iter().map(|x| (x.end - x.start) as usize).collect();
        let in_box = strides(&shape);
        let mut listed = BTreeSet::new();
        for (place, cell) in &self.cells {
            let (mut left, mut to, mut inside) = (*place, 0, true);
            for (i, (_, size)) in axes.iter().enumerate().rev() {
                let at = self.starts[i] + (left % *size as u64) as i64;
                left /= *size as u64;
                inside &= ends[i].contains(&at);
                to += (at - ends[i].start).max(0) as usize * in_box[i];
            }
            if inside {
                found(*cell, to);
                listed.insert(to);
            }
        }
        let Some(rest) = self.rest else { return };
        for to in (0..shape.iter().product()).filter(|to| !listed.contains(to)) {
            let covered = (0..axes.len()).all(|i| {
                let at = ends[i].start + (to / in_box[i] % shape[i]) as i64;
                (self.starts[i]..self.starts[i] + axes[i].1 as i64).contains(&at)
            });
            if covered {
                found(rest, to);
            }
        }
    }
}

/// The records that pass, and those that might have given a cell of the box and cannot be read here.
fn among(table: &Table, grid: &Grid, ends: &[Range<i64>], f: &Among) -> (Vec<usize>, Vec<String>) {
    let (rows, mut without) = table.among(f);
    let touches = |starts: &[i64]| starts.iter().zip(&grid.axes).zip(ends).all(|((&s, (_, size)), end)| s < end.end && end.start < s + *size as i64);
    let missing = rows.iter().filter(|&&row| apart(table, row, &grid.axes, &grid.cells).is_some_and(|starts| touches(&starts)));
    without.extend(missing.map(|&row| table.ids[row].clone()));
    without.sort_unstable();
    (rows, without)
}

/// Cells of one block inside a box: a run of neighbours, as where it lies among the numbers of the column and where in the box, or
/// one alone.
enum Found<'c> {
    Run(&'c Cells, Range<usize>, usize),
    One(f64, usize),
}

/// Calls `found` with the cells of these blocks inside the box, and their row. Blocks come by id, so every device that holds the
/// same records reads them alike.
fn each_block(table: &Table, grid: &Grid, ends: &[Range<i64>], mut rows: Vec<usize>, mut found: impl FnMut(usize, Found)) {
    rows.sort_by(|a, b| by_utf16(&table.ids[*a], &table.ids[*b]));
    let in_box = strides(&ends.iter().map(|x| (x.end - x.start) as usize).collect::<Vec<_>>());
    for row in rows {
        let Some((starts, run)) = starts(table, row, &grid.axes, &grid.cells) else {
            if let Some(few) = few(table, row, &grid.axes, &grid.cells) {
                few.inside(&grid.axes, ends, |cell, at| found(row, Found::One(cell, at)));
            }
            continue;
        };
        let cells = &table.columns[&grid.cells].cells;
        let in_block = strides(&grid.axes.iter().map(|x| x.1).collect::<Vec<_>>());
        let shared: Vec<Range<i64>> =
            starts.iter().zip(&grid.axes).zip(ends).map(|((&s, (_, size)), end)| s.max(end.start)..(s + *size as i64).min(end.end)).collect();
        if shared.iter().any(Range::is_empty) {
            continue;
        }
        let last = shared.len() - 1;
        let long = (shared[last].end - shared[last].start) as usize;
        // Each cell of the other axes that the block and the box share begins a run along the last one.
        let mut at: Vec<i64> = shared.iter().map(|x| x.start).collect();
        'runs: loop {
            let from = |starts: &dyn Fn(usize) -> i64, by: &[usize]| (0..=last).map(|i| (at[i] - starts(i)) as usize * by[i]).sum::<usize>();
            let source = run.start + from(&|i| starts[i], &in_block);
            found(row, Found::Run(cells, source..source + long, from(&|i| ends[i].start, &in_box)));
            for i in (0..last).rev() {
                at[i] += 1;
                if at[i] < shared[i].end {
                    continue 'runs;
                }
                at[i] = shared[i].start;
            }
            break;
        }
    }
}

/// Whether the box has a low and a high end for each axis.
fn fits(grid: &Grid, ends: &[Range<i64>]) -> bool {
    !grid.axes.is_empty() && ends.len() == grid.axes.len() && ends.iter().all(|x| !x.is_empty())
}

/// The cells inside a box, given for each axis as a range. `None` when the box does not fit the grid.
pub fn slice(columns: &Columns, grid: &Grid, ends: &[Range<i64>], f: &Among) -> Option<Reading<Slice>> {
    if !fits(grid, ends) {
        return None;
    }
    let mut out = Slice::new(ends.iter().map(|x| (x.end - x.start) as usize).collect());
    let Some(table) = columns.tables.get(&grid.concept) else { return Some(Reading { value: out, settled: !f.current, without: vec![] }) };
    let (rows, without) = among(table, grid, ends, f);
    // The row that gave each cell, from 1.
    let mut from = vec![0usize; out.data.len()];
    let mut disputed = Vec::new();
    let mut contested = BTreeSet::new();
    let mut put = |row: usize, cell: f64, at: usize| {
        if from[at] == 0 {
            out.data[at] = cell;
            from[at] = row + 1;
            out.missing -= 1;
        } else if out.data[at] != cell {
            contested.insert((from[at] - 1, row));
            disputed.push(at);
        }
    };
    each_block(table, grid, ends, rows, |row, cells| match cells {
        Found::Run(column, source, target) => of_any_kind!(column, all => {
            for (cell, at) in all[source].iter().zip(target..) {
                put(row, f64::from(*cell), at);
            }
        }),
        Found::One(cell, at) => put(row, cell, at),
    });
    for at in disputed {
        out.data[at] = f64::NAN;
    }
    out.contested = contested.into_iter().map(|(a, b)| (table.ids[a].clone(), table.ids[b].clone())).collect();
    out.contested.sort_unstable();
    Some(Reading { value: out, settled: !f.current, without })
}

/// The least and the greatest of the cells in a box, or `None` when there is none. They are settled as bounds: a later
/// block only moves them apart, so both values of a cell that two records dispute count.
pub fn extremes(columns: &Columns, grid: &Grid, ends: &[Range<i64>], f: &Among) -> Option<Reading<Option<(f64, f64)>>> {
    if !fits(grid, ends) {
        return None;
    }
    let (mut value, mut without) = (None, vec![]);
    if let Some(table) = columns.tables.get(&grid.concept) {
        let rows;
        (rows, without) = among(table, grid, ends, f);
        let mut put = |x: f64| value = Some(value.map_or((x, x), |(a, b): (f64, f64)| (a.min(x), b.max(x))));
        each_block(table, grid, ends, rows, |_, cells| match cells {
            Found::Run(column, source, _) => of_any_kind!(column, all => all[source].iter().for_each(|x| put(f64::from(*x)))),
            Found::One(x, _) => put(x),
        });
    }
    Some(Reading { value, settled: !f.current, without })
}
