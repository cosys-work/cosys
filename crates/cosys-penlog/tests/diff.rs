//! Records that hold only what changed, in a log.

use std::collections::BTreeMap;

use cosys_penlog::*;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Serialize, Deserialize)]
struct Scan1 {
    name: String,
    cells: Vec<f64>,
}

fn log() -> Log {
    let kind = RecordKind::of::<Scan1>("scan@1").unwrap().archetype(Archetype::Versioned(Shape::Categorical)).with_diffs().unwrap();
    Log::open(Parts {
        engine: Box::new(MemoryEngine::default()),
        vault: Box::new(MemoryVault::default()),
        door: Box::new(Kinds::new([kind], |_: &Record| Verdict::Yes).unwrap()),
        signer: Some(Box::new(MemorySigner::from_secret([7; 32]))),
        interest: None,
    })
    .unwrap()
}
fn draft(entity: &str, stamp: i64, replaces: Option<&str>, body: Value) -> Draft {
    let refs = replaces.into_iter().map(|x| ("supersedes", x).into()).collect();
    Draft { concept: "scan@1".into(), stamp, entity: entity.into(), refs, body }
}
fn one(log: &Log, d: Draft) -> String {
    log.append(&[d]).unwrap().remove(0)
}
fn latest(log: &Log) -> Value {
    log.heads("scan@1", "a").unwrap().rows.pop().unwrap().record.body
}
fn by_id(log: &Log, id: &str) -> Row {
    by_id_or(log, id).unwrap()
}
/// Writes versions of an entity, each as what changed, and gives their ids and whole bodies.
fn versions(log: &Log, entity: &str, count: i64) -> Vec<(String, Value)> {
    let body = json!({ "name": "one", "cells": (0..500).map(|i| f64::from(i % 90) + 0.5).collect::<Vec<_>>() });
    let mut all = vec![(one(log, draft(entity, 0, None, body.clone())), body)];
    for stamp in 1..count {
        let (last, body) = all.last().unwrap();
        let mut next = body.clone();
        next["cells"][stamp as usize * 70 % 500] = json!(-1.25);
        next["cells"][499] = json!(stamp as f64);
        let diff = diff_of(body, &next).unwrap();
        assert!(diff.to_string().len() < 90);
        let id = one(log, draft(entity, stamp, Some(last), diff));
        all.push((id, next));
    }
    all
}

#[test]
fn are_written_small_and_read_whole() {
    let log = log();
    let all = versions(&log, "a", 6);
    let (last, body) = all.last().unwrap();
    assert_eq!(latest(&log), *body);
    assert_eq!(log.value("scan@1", "a").unwrap().value.as_ref(), Some(body));
    let asked = Scan { entities: Some(vec!["a".into()]), ..Scan::default() };
    let read = log.scan(&asked).unwrap();
    assert!(read.iter().zip(&all).all(|(row, (id, body))| row.record.id == *id && row.record.body == *body));
    assert_eq!(log.written(&asked).unwrap().iter().filter(|row| is_diff(&row.record.body)).count(), 5);
    let point = log.point().unwrap();

    // What its kind would not read whole, and what is no diff at all.
    let bad = json!({ "@diff": { "put": [[["name"], 1]] } });
    let named = one(&log, draft("a", 7, Some(last), bad));
    assert!(matches!(by_id(&log, &named).content, Content::Invalid(why) if why.contains("string")));
    assert!(log.append(&[draft("a", 8, Some(&named), json!({ "@diff": { "put": [[[], 1]] } }))]).is_err());
    let other = one(&log, draft("b", 1, None, json!({ "name": "b", "cells": [] })));
    let astray = one(&log, draft("a", 9, Some(&other), json!({ "@diff": {} })));
    assert!(matches!(by_id(&log, &astray).content, Content::Invalid(why) if why.contains("same thing")));
    // The version that it says it replaces is the latest still, with a doubt.
    let heads = log.heads("scan@1", "a").unwrap();
    assert_eq!((heads.rows.len(), &heads.rows[0].record.body, heads.doubted), (1, body, vec![last.clone()]));
    let past = log.as_of(point.as_deref()).unwrap();
    assert_eq!(past.heads("scan@1", "a").unwrap().rows[0].record.body, *body);
}

/// Keeps what it was told, as a screen's own table would.
#[derive(Default)]
struct Shown(u64, BTreeMap<String, Value>);
impl Projection for Shown {
    fn at(&self) -> Result<u64, String> {
        Ok(self.0)
    }
    fn apply(&mut self, number: u64, changes: &[Change]) -> Result<(), String> {
        self.0 = number;
        for change in changes {
            match change {
                Change::Show(r) => drop(self.1.insert(r.id.clone(), r.body.clone())),
                Change::Hide(id) => drop(self.1.remove(id)),
            }
        }
        Ok(())
    }
}
fn cells(body: &Value) -> Vec<Option<f64>> {
    body["cells"].as_array().into_iter().flatten().map(Value::as_f64).collect()
}
/// What a screen's columns have of each version is what new ones would.
fn as_if_new(columns: &Columns, log: &Log, all: &[(String, Value)]) {
    let mut fresh = Columns::new(&["scan@1"]);
    fresh.follow(log).unwrap();
    for (id, _) in all {
        assert_eq!(columns.get("scan@1", id), fresh.get("scan@1", id));
        let row = by_id_or(log, id);
        assert_eq!(columns.get("scan@1", id).map(|r| cells(&r.body)), row.map(|row| cells(&row.record.body)));
    }
}
fn by_id_or(log: &Log, id: &str) -> Option<Row> {
    log.scan(&Scan { ids: Some(vec![id.to_owned()]), ..Scan::default() }).unwrap().pop()
}
/// A log of which one tile has come so far.
struct Only<'l>(Served<'l>, String);
impl Source for Only<'_> {
    fn list(&self) -> Result<Vec<String>, String> {
        Ok(vec![self.1.clone()])
    }
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
        self.0.get(name)
    }
}

#[test]
fn every_reader_follows_what_comes_late_and_what_is_redacted() {
    let (here, there) = (log(), log());
    let (mut columns, mut shown) = (Columns::new(&["scan@1"]), Shown::default());
    let all = versions(&here, "a", 4);
    // The second version comes last, and then its key.
    // Each version is in a tile of its own.
    let tile_of = |id: &str| {
        let holds = |name: &String| {
            let probe = log();
            probe.pull(&Only(here.served(), name.clone()), None).unwrap();
            by_id_or(&probe, id).is_some()
        };
        here.served().list().unwrap().into_iter().find(holds).unwrap()
    };
    for at in [0, 2, 3, 1] {
        let id = &all[at].0;
        there.pull(&Only(here.served(), tile_of(id)), None).unwrap();
        there.accept(&here.keys(std::slice::from_ref(id)).unwrap()).unwrap();
        columns.follow(&there).unwrap();
        there.follow(&mut shown).unwrap();
        as_if_new(&columns, &there, &all);
        let open = if at == 1 { 4 } else { 1 };
        assert_eq!(shown.1.len(), open);
    }
    assert!(all.iter().all(|(id, body)| shown.1[id] == *body));
    assert_eq!(there.heads("scan@1", "a").unwrap().rows[0].record.body, all[3].1);
    let at = there.last().unwrap();

    let kept = here.redact(std::slice::from_ref(&all[1].0), 9).unwrap().kept;
    assert_eq!(kept.len(), 1);
    there.pull(&here.served(), None).unwrap();
    columns.follow(&there).unwrap();
    there.follow(&mut shown).unwrap();
    assert_eq!(shown.1.keys().collect::<Vec<_>>(), [&all[0].0]);
    as_if_new(&columns, &there, &all);
    for (id, _) in &all[1..] {
        assert!(matches!(by_id(&there, id).content, Content::Redacted(_)));
        assert_eq!((by_id(&there, id).record.entity.as_str(), columns.get("scan@1", id).unwrap().body), ("", Value::Null));
    }
    let latest = there.latest_since(at, "scan@1").unwrap();
    assert_eq!(latest.closed.len(), 3);

    // The key of what the third read as opens it, and the one after it.
    there.accept(&here.keys(&kept).unwrap()).unwrap();
    columns.follow(&there).unwrap();
    there.follow(&mut shown).unwrap();
    as_if_new(&columns, &there, &all);
    for (id, body) in &all[2..] {
        assert_eq!((&by_id(&there, id).record.body, &shown.1[id]), (body, body));
    }
    assert!(!shown.1.contains_key(&all[1].0));
}

#[test]
fn a_list_of_numbers_is_given_as_tensors() {
    let log = log();
    let mut all = versions(&log, "a", 20);
    let (last, body) = all.last().unwrap().clone();
    // A change of something else, one of a run, and a version written whole.
    let mut next = body.clone();
    next["name"] = json!("another name");
    let renamed = one(&log, draft("a", 20, Some(&last), diff_of(&body, &next).unwrap()));
    all.push((renamed.clone(), next.clone()));
    let run = json!({ "@diff": { "splice": [[["cells"], 10, 3, [7, 8.5, 9]]] } });
    next = with_diff(&next, &run).unwrap();
    all.push((one(&log, draft("a", 21, Some(&renamed), run)), next.clone()));
    all.push((one(&log, draft("a", 22, None, next.clone())), next));
    for leaf in [1, 7, 64, 1000] {
        let f = log.frames("scan@1", "a", "cells", leaf).unwrap();
        assert_eq!((f.ids.len(), f.length, f.without.len()), (23, 500, 0));
        for (v, (id, body)) in all.iter().enumerate() {
            assert_eq!((&f.ids[v], json!(f.frame(v).unwrap())), (id, body["cells"].as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect()));
        }
        assert_eq!(f.changed_leaves(19, 20), Vec::<usize>::new());
        if leaf == 64 {
            assert_eq!(f.changed_leaves(0, 1), [1, 7]);
            assert!(f.pool.len() < 60 * 64);
        }
    }
    assert!(log.frames("scan@1", "a", "name", 64).unwrap().without.len() == 23);
    log.redact(std::slice::from_ref(&all[0].0), 30).unwrap();
    let f = log.frames("scan@1", "a", "cells", 64).unwrap();
    assert_eq!((f.ids.len(), f.without.len()), (22, 0));
    assert_eq!(f.ids[0], all[1].0);
    one(&log, draft("a", 40, None, json!({ "name": "", "cells": [1] })));
    assert!(log.frames("scan@1", "a", "cells", 64).is_err());
}
