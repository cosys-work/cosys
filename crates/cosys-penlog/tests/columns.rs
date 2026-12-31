//! What is read by column: the same as `@cosys/penlog` reads (`../vectors/columns.json`), from a sealed log as from
//! records alone, and that a correction, a redaction and a key that comes late each show.

use std::collections::{BTreeSet, HashMap};

use cosys_penlog::arrays::{self, Grid};
use cosys_penlog::series::{self, Every, Point, Series, Step};
use cosys_penlog::vectors::{self, Hit, Metric, Near};
use cosys_penlog::*;
use serde_json::{json, Value};

fn vectors() -> Value {
    serde_json::from_str(include_str!("../../../packages/penlog/vectors/columns.json")).unwrap()
}
fn list(x: &Value) -> &Vec<Value> {
    x.as_array().unwrap()
}
fn f64s(x: &Value) -> Vec<f64> {
    list(x).iter().map(|x| x.as_f64().unwrap()).collect()
}
fn text(x: &Value) -> String {
    x.as_str().unwrap().to_owned()
}
fn records() -> Vec<Record> {
    list(&vectors()["records"]).iter().map(|x| Record::from_json(x).unwrap()).collect()
}
const HELD: [&str; 3] = ["level@1", "place@1", "heat@1"];
fn columns() -> Columns {
    let mut columns = Columns::new(&HELD);
    records().iter().for_each(|x| columns.add(x, true));
    columns
}
/// `to` is a time in a series, and the vector in a search, whose last time is `until`.
fn among(q: &Value, to: &str) -> Among {
    Among {
        entities: q["entity"].as_str().map(|x| vec![x.to_owned()]),
        from: q["from"].as_f64(),
        to: q[to].as_f64(),
        current: q["current"] == true,
        as_of: q["asOf"].as_i64(),
    }
}
fn point(p: &Value) -> Point {
    Point {
        id: text(&p["id"]),
        place: p["place"].as_u64().map(|x| x as usize),
        entity: text(&p["entity"]),
        at: p["at"].as_f64().unwrap(),
        value: p["value"].as_f64().unwrap(),
    }
}

#[test]
fn series_are_those_of_typescript() {
    let (all, columns) = (vectors(), columns());
    for x in list(&all["series"]) {
        let q = &x["q"];
        let step = match &q["step"] {
            Value::String(path) => Some(Step::Path(path.clone())),
            other => other.as_f64().map(Step::Every),
        };
        let s = Series { step, ..Series::numbers(q["concept"].as_str().unwrap(), q["path"].as_str().unwrap()) };
        let f = among(q, "to");
        let every = Every { length: 24.0, offset: 5.0 };
        assert_eq!(series::latest(&columns, &s, &f).value, list(&x["latest"]).iter().map(point).collect::<Vec<_>>(), "{q}");
        let mine = series::points(&columns, &s, &f);
        assert_eq!((mine.settled, mine.without), (!f.current, vec![]));
        // Of the current version, and as of a time, they are what the windows were made from.
        let windows = series::windows(&columns, &s, &f, every, &[1.0, 50.0, 90.0, 100.0]);
        assert_eq!(windows.value.iter().map(|w| w.count).sum::<usize>(), mine.value.len());
        if x.get("points").is_some() {
            assert_eq!(mine.value, list(&x["points"]).iter().map(point).collect::<Vec<_>>(), "{q}");
            let buckets: Vec<Value> = (series::buckets(&columns, &s, &f, every).value.iter())
                .map(|b| json!([b.at, b.count, b.least, b.greatest]))
                .collect();
            let theirs = list(&x["buckets"]).iter().map(|b| json!([b["at"].as_f64(), b["count"], b["least"].as_f64(), b["greatest"].as_f64()]));
            assert_eq!(buckets, theirs.collect::<Vec<_>>(), "{q}");
        }
        assert!(!windows.settled);
        assert_eq!(windows.value.len(), list(&x["windows"]).len());
        for (w, theirs) in windows.value.iter().zip(list(&x["windows"])) {
            let of = |name: &str| theirs[name].as_f64().unwrap();
            let p = |name: &str| theirs["percentiles"][name].as_f64().unwrap();
            assert_eq!([w.at, w.least, w.greatest, w.sum], [of("at"), of("least"), of("greatest"), of("sum")], "{q}");
            assert_eq!([w.mean, w.first, w.last, w.deviation], [of("mean"), of("first"), of("last"), of("deviation")], "{q}");
            assert_eq!((w.count as f64, &w.percentiles), (of("count"), &vec![p("1"), p("50"), p("90"), p("100")]));
        }
    }
}

#[test]
fn searches_are_those_of_typescript() {
    let (all, columns) = (vectors(), columns());
    let hits = |x: &Value| list(x).iter().map(|h| Hit { id: text(&h["id"]), distance: h["distance"].as_f64().unwrap() }).collect::<Vec<_>>();
    for x in list(&all["vectors"]) {
        let q = &x["q"];
        let to = f64s(&q["to"]);
        let metric = match q["metric"].as_str() {
            Some("cosine") => Metric::Cosine,
            Some("dot") => Metric::Dot,
            _ => Metric::L2,
        };
        let near = Near { concept: q["concept"].as_str().unwrap(), path: q["path"].as_str().unwrap(), to: &to, metric };
        let f = among(q, "until");
        assert_eq!(vectors::nearest(&columns, near, 7, &f).value, hits(&x["nearest"]), "{q}");
        let within = vectors::within(&columns, near, 1.4, &f);
        assert_eq!((within.value, within.settled), (hits(&x["within"]), !f.current), "{q}");
    }
}

#[test]
fn a_vector_that_comes_after_a_search_is_found() {
    let mut columns = columns();
    let near = Near { concept: "place@1", path: "in.v", to: &[1.0; 10], metric: Metric::Cosine };
    let first = |columns: &Columns| vectors::nearest(columns, near, 1, &Among::default()).value.remove(0);
    let before = first(&columns);
    let new = Record { id: "new".into(), body: json!({ "in": { "v": vec![2.0; 10] } }), ..columns.get("place@1", "v1").unwrap() };
    columns.add(&new, true);
    let after = first(&columns);
    assert_eq!(after.id, "new");
    assert!(after.distance.abs() < 1e-12);
    columns.add(&new, false);
    assert_eq!(first(&columns), before);
}

fn grid() -> Grid {
    Grid { concept: "heat@1".into(), axes: vec![("y".into(), 2), ("x".into(), 3)], cells: "v".into() }
}

#[test]
fn slices_are_those_of_typescript() {
    let (all, columns) = (vectors(), columns());
    let end = |x: &Value| x[0].as_i64().unwrap()..x[1].as_i64().unwrap();
    for x in list(&all["slices"]) {
        let ends: Vec<_> = list(&x["box"]).iter().map(end).collect();
        let f = Among { current: x["current"] == true, ..Among::default() };
        let mine = arrays::slice(&columns, &grid(), &ends, &f).unwrap();
        // JSON has no NaN, and writes null for it.
        assert_eq!(json!(mine.value.data.iter().map(|x| Some(*x).filter(|x| !x.is_nan())).collect::<Vec<_>>()), json!(list(&x["data"]).iter().map(Value::as_f64).collect::<Vec<_>>()));
        assert_eq!((json!(mine.value.shape), json!(mine.value.missing)), (x["shape"].clone(), x["missing"].clone()));
        let theirs: BTreeSet<(String, String)> = list(&x["contested"]).iter().map(|p| (text(&p[0]), text(&p[1]))).collect();
        assert_eq!(mine.value.contested, theirs.into_iter().collect::<Vec<_>>());
        let far = arrays::extremes(&columns, &grid(), &ends, &f).unwrap();
        assert_eq!(far.value, x["ends"]["least"].as_f64().zip(x["ends"]["greatest"].as_f64()));
        assert_eq!((mine.settled, far.settled), (!f.current, !f.current));
    }
    assert!(arrays::slice(&columns, &grid(), std::slice::from_ref(&(0..1)), &Among::default()).is_none());
    assert!(arrays::slice(&columns, &grid(), &[0..1, 1..1], &Among::default()).is_none());
}

#[test]
fn views_give_the_rows_of_typescript() {
    let (all, columns) = (vectors(), columns());
    for (name, view) in all["views"].as_object().unwrap() {
        let by_id = |rows: Vec<Record>| rows.into_iter().map(|r| (r.id.clone(), canonical_json(&r.to_json()))).collect::<HashMap<_, _>>();
        let mine = columns.rows(name, &View::from_json(view).unwrap());
        let theirs: Vec<Record> = list(&all["rows"][name]).iter().map(|x| Record::from_json(x).unwrap()).collect();
        assert_eq!(mine.len(), theirs.len(), "{name}");
        assert_eq!(by_id(mine), by_id(theirs), "{name}");
    }
    let bad = [
        json!({ "concept": "a@1", "columns": {}, "frontier": "head" }),
        json!({ "concept": "a@1" }),
        json!({ "columns": {} }),
        json!({ "concept": "a@1", "columns": { "x": { "path": "x", "type": "date" } } }),
        json!({ "concept": "a@1", "columns": {}, "each": { "kind": "pages" } }),
        json!({ "concept": "a@1", "columns": {}, "each": { "kind": "cells", "cells": "v", "axes": [{ "path": "x", "size": 0 }] } }),
    ];
    assert!(bad.iter().all(|x| View::from_json(x).is_err()));
}

struct Anything;
impl Door for Anything {
    fn may_write(&self, _: &Record) -> Verdict {
        Verdict::Yes
    }
    fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
        Ok(content)
    }
}
fn log(secret: u8) -> Log {
    let signer = Some(Box::new(MemorySigner::from_secret([secret; 32])) as _);
    let (engine, vault) = (Box::new(MemoryEngine::default()), Box::new(MemoryVault::default()));
    Log::open(Parts { engine, vault, door: Box::new(Anything), signer, interest: None }).unwrap()
}
fn draft(concept: &str, stamp: i64, entity: &str, refs: &[(&str, &str)], body: Value) -> Draft {
    Draft { concept: concept.into(), stamp, entity: entity.into(), refs: refs.iter().map(|x| (*x).into()).collect(), body }
}

/// The columns of a log by following it are those of one read of all of it.
fn as_if_new(columns: &Columns, log: &Log) {
    let mut new = Columns::new(&["level@1"]);
    new.follow(log).unwrap();
    let ids: BTreeSet<String> = log.scan(&Scan::default()).unwrap().into_iter().map(|row| row.record.id).collect();
    for id in ids {
        assert_eq!(columns.get("level@1", &id), new.get("level@1", &id));
    }
    let level = Series::stretches("level@1", "v", "step");
    for current in [false, true] {
        let f = Among { current, ..Among::default() };
        assert_eq!(series::points(columns, &level, &f), series::points(&new, &level, &f));
    }
}

#[test]
fn a_sealed_log_is_followed() {
    let log = log(1);
    let mut columns = Columns::new(&["level@1"]);
    let level = Series::stretches("level@1", "v", "step");
    let values = |columns: &Columns, current: bool| {
        let read = series::points(columns, &level, &Among { current, ..Among::default() });
        (read.value.iter().map(|p| p.value).collect::<Vec<_>>(), read.without)
    };
    let long: Vec<f64> = (0..20).map(f64::from).collect();
    let first = log.append(&[draft("level@1", 100, "a", &[], json!({ "v": long, "step": 1 })), draft("other@1", 1, "a", &[], json!({ "v": 1 }))]).unwrap();
    columns.follow(&log).unwrap();
    assert_eq!(values(&columns, false), (long.clone(), vec![]));
    assert!(columns.get("other@1", &first[1]).is_none());

    let next = log.append(&[draft("level@1", 200, "b", &[("supersedes", &first[0])], json!({ "v": 7 }))]).unwrap();
    columns.follow(&log).unwrap();
    assert_eq!(values(&columns, true), (vec![7.0], vec![]));
    as_if_new(&columns, &log);

    // Redacted, a correction still counts, and nothing of what it held is left.
    log.redact(&next, 300).unwrap();
    columns.follow(&log).unwrap();
    assert_eq!(values(&columns, true), (vec![], next.clone()));
    assert_eq!(values(&columns, false), (long, next.clone()));
    assert_eq!(columns.get("level@1", &next[0]).unwrap().body, Value::Null);
    as_if_new(&columns, &log);
    columns.follow(&log).unwrap();
    as_if_new(&columns, &log);
}

#[test]
fn a_key_that_comes_late_opens_a_column() {
    let (ana, bo) = (log(1), log(2));
    let ids = ana.append(&[draft("level@1", 1, "a", &[], json!({ "v": 5 })), draft("level@1", 2, "a", &[], json!("nonsense!"))]).unwrap();
    let remote = MemoryRemote::default();
    ana.push(&remote).unwrap();
    bo.pull(&remote, None).unwrap();
    let mut columns = Columns::new(&["level@1"]);
    let level = Series::numbers("level@1", "v");
    columns.follow(&bo).unwrap();
    let read = series::points(&columns, &level, &Among::default());
    assert_eq!((read.value.len(), read.without.len()), (0, 2));
    bo.accept(&ana.keys(&ids[..1]).unwrap()).unwrap();
    columns.follow(&bo).unwrap();
    let read = series::points(&columns, &level, &Among::default());
    assert_eq!((read.value[0].value, read.without), (5.0, vec![ids[1].clone()]));
    as_if_new(&columns, &bo);
    // The columns of another log are not taken for this one's.
    assert!(matches!(columns.follow(&log(3)), Err(LogError::Ahead)));
}

#[cfg(feature = "typeql")]
#[test]
fn typeql_asks_views() {
    let all = vectors();
    let columns = columns();
    let view = |name: &str| View::from_json(&all["views"][name]).unwrap();
    let mut facts = Facts::new(Types::default());
    for r in records() {
        facts.add(&r, true);
    }
    for name in ["level-point@1", "heat-cell@1", "level-link@1"] {
        facts.add_view(name, &columns, &view(name), |_| true);
    }
    let rows = |facts: &Facts, question: &str| {
        let answer = facts.ask(question, &[]).unwrap();
        assert!(answer.unseen.is_empty(), "{:?}", answer.unseen);
        answer
    };
    // Every number, alone or in a stretch, and nobody asks which.
    let points = list(&all["rows"]["level-point@1"]);
    let high = points.iter().filter(|p| p["body"]["level"].as_f64().unwrap() > 100.0).count();
    let answer = rows(&facts, "match $p isa level-point, has level $v; $v > 100; select $p, $v;");
    assert_eq!((answer.rows.len(), answer.settled), (high, true));
    // A row leads to its record, and from there on.
    let answer = rows(&facts, r#"match $c isa heat-cell, has x 4, has y 1, has heat $h, links (made-from: $b); $b has v $v; $v == $h; select $c, $h;"#);
    assert_eq!(answer.rows.len(), 2);
    let answer = rows(&facts, r#"match $l isa level-link, has role "supersedes", has to $id; $old has pen_id == $id; select $old;"#);
    assert_eq!(answer.rows, [[Term::Record("1s3".into())], [Term::Record("1t2".into())]]);

    // Who may not read a record may not read its rows, and a closed one is named.
    let mut mine = Facts::new(Types::default());
    mine.add_view("level-point@1", &columns, &view("level-point@1"), |r| r.entity == "a");
    let answer = rows(&mine, "match $p isa level-point, has pen_entity $e; select $e; distinct;");
    assert_eq!(answer.rows, [[Term::Field("pen_entity".into(), "a".into())]]);
    let mut closed = Columns::new(&HELD);
    records().iter().for_each(|x| closed.add(x, x.id != "2t1"));
    let mut facts = Facts::new(Types::default());
    facts.add(&records()[0], false);
    assert!(rows(&facts, "match $r isa level;").without.is_empty());
    facts.add_view("level-point@1", &closed, &view("level-point@1"), |_| true);
    for question in ["match $p isa level-point;", "match $p has pen_stamp 1;", "match $p links (made-from: $r);", "match $p isa! $k;"] {
        assert_eq!(rows(&facts, question).without, ["2t1"], "{question}");
    }
}

#[test]
fn a_block_that_lies_in_pieces_is_named() {
    let block = |id: &str, x: i64, shape: [i64; 2]| Record {
        id: id.into(),
        body: json!({ "y": 0, "x": x, "v": { "type": "application/x-penlog-cells", "size": 6, "fileKey": "", "pieces": ["ab"], "cells": "u8", "shape": shape, "chunk": shape } }),
        ..records().into_iter().find(|x| x.concept == "heat@1").unwrap()
    };
    let mut columns = Columns::new(&["heat@1"]);
    for r in [block("near", 0, [2, 3]), block("far", 3, [2, 3]), block("odd", 0, [3, 2])] {
        columns.add(&r, true);
    }
    let all = Among::default();
    for (ends, named) in [([0..2, 0..3], vec!["near"]), ([0..2, 2..4], vec!["far", "near"]), ([2..4, 0..3], vec![])] {
        let mine = arrays::slice(&columns, &grid(), &ends, &all).unwrap();
        assert_eq!((mine.value.missing, &mine.without), (mine.value.data.len(), &named.iter().map(|x| x.to_string()).collect()));
        let far = arrays::extremes(&columns, &grid(), &ends, &all).unwrap();
        assert_eq!((far.value, far.without), (None, mine.without));
    }
    #[cfg(feature = "typeql")]
    {
        let mut facts = Facts::new(Types::default());
        facts.add_view("heat-cell@1", &columns, &View::from_json(&vectors()["views"]["heat-cell@1"]).unwrap(), |_| true);
        assert_eq!(facts.ask("match $c isa heat-cell;", &[]).unwrap().without, ["far", "near"]);

        // One of an array larger than any memory gives the cells it lists, and no rows when it speaks for all of them.
        let wide = json!([{ "path": "y", "size": 1 << 26 }, { "path": "x", "size": 1 << 26 }]);
        let view = json!({ "concept": "heat@1", "each": { "kind": "cells", "axes": wide, "cells": "v" }, "columns": { "x": { "path": "@at.x", "type": "int" } } });
        let view = View::from_json(&view).unwrap();
        let few = |id: &str, v: Value| Record { id: id.into(), body: json!({ "y": 0, "x": 0, "v": v }), ..block("", 0, [2, 3]) };
        let mut columns = Columns::new(&["heat@1"]);
        columns.add(&few("some", json!({ "at": [5, 1u64 << 40], "v": [1, 2] })), true);
        columns.add(&few("all", json!({ "at": [5], "v": [1], "rest": 0 })), true);
        assert_eq!(columns.rows("c@1", &view).iter().map(|r| r.body.clone()).collect::<Vec<_>>(), [json!({ "x": 5 }), json!({ "x": 0 })]);
        let mut facts = Facts::new(Types::default());
        facts.add_view("c@1", &columns, &view, |_| true);
        assert_eq!(facts.ask("match $c isa c;", &[]).unwrap().without, ["all"]);
        let grid = Grid { axes: vec![("y".into(), 1 << 26), ("x".into(), 1 << 26)], ..grid() };
        let mine = arrays::slice(&columns, &grid, &[16384..16385, 0..2], &all).unwrap().value;
        assert_eq!((mine.data[1], mine.contested), (0.0, vec![("all".into(), "some".into())]));
    }
}
