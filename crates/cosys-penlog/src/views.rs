//! Views: how a record becomes rows, whatever form it is stored in. A view says it with the same JSON as a
//! table of `@cosys/penlog`, and gives the same rows, each as a record that can only be read.
//!
//! | `each` | A row is | Paths it gives besides the record's own |
//! | --- | --- | --- |
//! | none | a record | |
//! | `points` | one number at one time | `@at`, `@value`, `@place` |
//! | `cells` | one cell of an array | `@at.<axis>` for each axis, `@value`, `@place` |
//! | `links` | one ref | `@role`, `@target` |

use std::collections::BTreeMap;

use serde_json::{Map, Value};

#[cfg(feature = "typeql")]
use crate::arrays::apart;
use crate::arrays::{few, starts};
use crate::columns::{Among, Columns, Table};
use crate::content::number;
use crate::json::canonical_json;
use crate::log::MADE_FROM;
use crate::record::{Record, Relation, MOST};
use crate::series::{each_number, Step};

/// A block that says what all its other cells are can stand for more of them than any memory holds.
const MOST_ROWS: u64 = 1 << 24;

fn size(axes: &[(String, usize)]) -> u64 {
    axes.iter().fold(1, |n, x| n.saturating_mul(x.1 as u64))
}

#[derive(Debug, Clone, PartialEq)]
enum Each {
    Record,
    Points { path: String, step: Option<Step> },
    Cells { axes: Vec<(String, usize)>, cells: String },
    Links,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    Text,
    Int,
    Real,
    Bool,
}

/// A concept read as rows with named columns.
#[derive(Debug, Clone, PartialEq)]
pub struct View {
    pub concept: String,
    each: Each,
    /// The name, path and type of each.
    pub(crate) columns: Vec<(String, String, Kind)>,
}

impl View {
    /// Reads a view, or says what is wrong with it. One of the latest versions alone is refused: a later version takes its
    /// rows back, and nothing in a row says so.
    pub fn from_json(view: &Value) -> Result<View, String> {
        let text = |at: &Value, key: &str| at.get(key).and_then(Value::as_str).map(str::to_owned).ok_or(format!("a view has no {key}"));
        if view.get("frontier").is_some_and(|x| !x.is_null()) {
            return Err("a view of the latest versions alone cannot be asked here".into());
        }
        let each = match view.get("each") {
            None => Each::Record,
            Some(each) => match text(each, "kind")?.as_str() {
                "links" => Each::Links,
                "points" => Each::Points {
                    path: text(each, "path")?,
                    step: match each.get("step") {
                        None => None,
                        Some(Value::String(path)) => Some(Step::Path(path.clone())),
                        Some(x) => Some(Step::Every(x.as_f64().ok_or("a step is a number or a path")?)),
                    },
                },
                "cells" => {
                    let axes = each.get("axes").and_then(Value::as_array).ok_or("a view of cells has axes")?;
                    let axis = |x: &Value| {
                        let size = x.get("size").and_then(Value::as_u64).filter(|n| *n > 0).ok_or("an axis has a size")?;
                        Ok::<_, String>((text(x, "path")?, size as usize))
                    };
                    Each::Cells { axes: axes.iter().map(axis).collect::<Result<_, _>>()?, cells: text(each, "cells")? }
                }
                other => return Err(format!("a row for each of {other} is not known")),
            },
        };
        let column = |(name, x): (&String, &Value)| {
            let kind = match text(x, "type")?.as_str() {
                "text" => Kind::Text,
                "int" => Kind::Int,
                "real" => Kind::Real,
                "bool" => Kind::Bool,
                other => return Err(format!("{other} is not a type of column")),
            };
            Ok((name.clone(), text(x, "path")?, kind))
        };
        let columns = view.get("columns").and_then(Value::as_object).ok_or("a view has columns")?;
        Ok(View { concept: text(view, "concept")?, each, columns: columns.iter().map(column).collect::<Result<_, _>>()? })
    }

    pub(crate) fn is_of_records(&self) -> bool {
        self.each == Each::Record
    }

    /// The rows of one record, as what each gives besides the record's own.
    fn rows(&self, table: &Table, row: usize) -> Vec<BTreeMap<String, Value>> {
        let of = |x: f64| number(x).unwrap_or(Value::Null);
        let mut out = Vec::new();
        match &self.each {
            Each::Record => out.push(BTreeMap::new()),
            Each::Links => out.extend(table.refs(row).iter().map(|Relation { role, target }| {
                BTreeMap::from([("@role".to_owned(), role.as_str().into()), ("@target".to_owned(), target.as_str().into())])
            })),
            Each::Points { path, step } => {
                each_number(table, row, path, step.as_ref(), (f64::NEG_INFINITY, f64::INFINITY), |at, value, place| {
                    out.push(BTreeMap::from([
                        ("@at".to_owned(), of(at)),
                        ("@value".to_owned(), of(value)),
                        ("@place".to_owned(), place.unwrap_or(0).into()),
                    ]));
                });
            }
            Each::Cells { axes, cells } => {
                let mut put = |starts: &[i64], place: u64, value: f64| {
                    let mut own = BTreeMap::from([("@value".to_owned(), of(value)), ("@place".to_owned(), place.into())]);
                    let mut left = place;
                    for ((path, size), start) in axes.iter().zip(starts).rev() {
                        own.insert(format!("@at.{path}"), (start + (left % *size as u64) as i64).into());
                        left /= *size as u64;
                    }
                    out.push(own);
                };
                if let Some((starts, run)) = starts(table, row, axes, cells) {
                    let all = &table.columns[cells].cells;
                    run.enumerate().for_each(|(place, at)| put(&starts, place as u64, all.at(at)));
                } else if let Some(few) = few(table, row, axes, cells).filter(|x| x.rest.is_none() || size(axes) <= MOST_ROWS) {
                    let mut listed = few.cells.iter().copied().peekable();
                    match few.rest {
                        None => listed.for_each(|(place, x)| put(&few.starts, place, x)),
                        Some(rest) => {
                            for place in 0..size(axes) {
                                let x = listed.next_if(|x| x.0 == place).map_or(rest, |x| x.1);
                                put(&few.starts, place, x);
                            }
                        }
                    }
                }
            }
        }
        out
    }
}

/// What a column shows of a value, or `None` when it is of another type.
pub(crate) fn shown(value: &Value, kind: Kind) -> Option<Value> {
    let whole = |x: f64| x.trunc() == x && x.abs() <= MOST as f64;
    match (kind, value) {
        (_, Value::Null) => None,
        (Kind::Text, Value::String(_)) => Some(value.clone()),
        (Kind::Text, other) => Some(canonical_json(other).into()),
        (Kind::Int, Value::Number(x)) => x.as_f64().filter(|x| whole(*x)).map(|_| value.clone()),
        (Kind::Real, Value::Number(_)) | (Kind::Bool, Value::Bool(_)) => Some(value.clone()),
        _ => None,
    }
}

impl Columns {
    /// The rows of a view, as records of a concept that goes by `name`: each has the author, stamp and entity of the record
    /// it comes from, which its `made-from` ref names, and that record's id with the
    /// view's name and the row's place after it.
    pub fn rows(&self, name: &str, view: &View) -> Vec<Record> {
        let Some(table) = self.tables.get(&view.concept) else { return vec![] };
        let (records, _) = table.among(&Among::default());
        let mut out = Vec::new();
        for row in records {
            let of_record: Vec<Option<Value>> = view.columns.iter().map(|(_, path, _)| table.value(row, path)).collect();
            for (place, own) in view.rows(table, row).into_iter().enumerate() {
                let cell = |((column, path, kind), whole): (&(String, String, Kind), &Option<Value>)| {
                    Some((column.clone(), shown(own.get(path).or(whole.as_ref())?, *kind)?))
                };
                let body: Map<String, Value> = view.columns.iter().zip(&of_record).filter_map(cell).collect();
                let refs = vec![Relation { role: MADE_FROM.to_owned(), target: table.ids[row].clone() }];
                let id = format!("{}#{name}#{place}", table.ids[row]);
                out.push(Record { id, refs, body: Value::Object(body), ..table.record_without_body(row, name) });
            }
        }
        out
    }

    /// The records of a view's concept that cannot be read here, whose block lies in pieces, or whose block stands for too many
    /// cells, so that their rows are missing.
    #[cfg(feature = "typeql")]
    pub(crate) fn closed(&self, view: &View) -> Vec<Record> {
        let Some(table) = self.tables.get(&view.concept) else { return vec![] };
        let unread = |row| {
            let Each::Cells { axes, cells } = &view.each else { return false };
            apart(table, row, axes, cells).is_some() || few(table, row, axes, cells).is_some_and(|x| x.rest.is_some() && size(axes) > MOST_ROWS)
        };
        (0..table.ids.len()).filter(|&row| !table.open[row] || unread(row)).map(|row| table.record_without_body(row, &view.concept)).collect()
    }
}
