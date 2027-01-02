//! What records come to, by the archetype of their kind, held to the same file as `@cosys/penlog`.

use cosys_penlog::{canonical_json, Archetype, Draft, Kinds, Log, LogError, MemoryEngine, MemorySigner, MemoryVault, Parts, Record, RecordKind, Relation, Shape, Verdict};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[test]
fn it_is_as_the_shared_vectors_say() {
    let cases: Value = serde_json::from_str(include_str!("../../../packages/penlog/vectors/archetypes.json")).unwrap();
    for case in cases.as_array().unwrap() {
        let archetype = Archetype::parse(&case["archetype"]).unwrap();
        assert_eq!(canonical_json(&archetype.to_json()), canonical_json(&case["archetype"]));
        let bodies: Vec<&Value> = case["bodies"].as_array().unwrap().iter().collect();
        let no: Vec<Value> = bodies.iter().enumerate().filter_map(|(at, x)| Some(json!({ "at": at, "why": archetype.misfit(x)? }))).collect();
        if !no.is_empty() || !case["no"].is_null() {
            assert_eq!(json!(no), case["no"], "{case}");
            continue;
        }
        match archetype.merge(&bodies) {
            Ok(value) => assert_eq!(canonical_json(&value.unwrap_or_default()), canonical_json(&case["value"]), "{case}"),
            Err(why) => assert_eq!(json!(why), case["fails"], "{case}"),
        }
    }
}

#[test]
fn what_is_no_archetype_is_refused() {
    let deep = (0..9).fold(json!("monoidal"), |part, _| json!({ "_tag": "product", "parts": { "a": part } }));
    for given in [
        json!("summed"),
        json!({ "tag": "monoidal" }),
        json!({ "_tag": "monoidal", "more": 1 }),
        json!({ "_tag": "product", "parts": {} }),
        json!({ "_tag": "product", "parts": { "a b": "monoidal" } }),
        json!({ "_tag": "versioned", "of": { "_tag": "versioned", "of": "monoidal" } }),
        json!({ "_tag": "versioned" }),
        json!(null),
        deep.clone(),
    ] {
        assert!(Archetype::parse(&given).is_err(), "{given}");
    }
    assert!(Archetype::parse(&deep["parts"]["a"]).is_ok());
}

#[derive(Serialize, Deserialize)]
struct Visit {
    count: i64,
    tags: Vec<String>,
}
#[derive(Serialize, Deserialize)]
struct Place {
    city: String,
}

fn log() -> Log {
    let tally = Shape::product([("count", Shape::Monoidal), ("tags", Shape::Algebraic)]).unwrap();
    let kinds = [
        RecordKind::of::<Visit>("visit@1").unwrap().archetype(tally).deletable(),
        RecordKind::of::<Place>("place@1").unwrap().archetype(Archetype::Versioned(Shape::Categorical)),
        RecordKind::of::<Place>("sum@1").unwrap().archetype(Shape::Monoidal),
        RecordKind::of::<Place>("note@1").unwrap(),
    ];
    Log::open(Parts {
        engine: Box::new(MemoryEngine::default()),
        vault: Box::new(MemoryVault::default()),
        door: Box::new(Kinds::new(kinds, |_: &Record| Verdict::Yes).unwrap()),
        signer: Some(Box::new(MemorySigner::from_secret([7; 32]))),
        interest: None,
    })
    .unwrap()
}
fn draft(concept: &str, stamp: i64, body: Value) -> Draft {
    Draft { concept: concept.into(), stamp, entity: "park:1".into(), refs: vec![], body }
}

#[test]
fn a_product_adds_up_and_joins_without_what_was_redacted() {
    let log = log();
    assert_eq!(log.value("visit@1", "park:1").unwrap().value, None);
    let (one, two) = (json!({ "count": 2, "tags": ["quiet"] }), json!({ "count": 3, "tags": ["old", "quiet"] }));
    let ids = log.append(&[draft("visit@1", 1, one), draft("visit@1", 2, two)]).unwrap();
    assert_eq!(log.value("visit@1", "park:1").unwrap().value, Some(json!({ "count": 5, "tags": ["quiet", "old"] })));
    log.redact(&ids[..1], 3).unwrap();
    assert_eq!(log.value("visit@1", "park:1").unwrap().value, Some(json!({ "count": 3, "tags": ["old", "quiet"] })));
}

#[test]
fn versions_come_to_the_latest_with_those_written_apart_beside_it() {
    let log = log();
    let old = log.append(&[draft("place@1", 1, json!({ "city": "Patan" }))]).unwrap();
    let refs = vec![Relation { role: "supersedes".into(), target: old[0].clone() }];
    log.append(&[Draft { refs, ..draft("place@1", 2, json!({ "city": "Thimi" })) }, draft("place@1", 3, json!({ "city": "Kirtipur" }))]).unwrap();
    let found = log.value("place@1", "park:1").unwrap();
    assert_eq!(found.value, Some(json!({ "city": "Kirtipur" })));
    assert_eq!(found.others.iter().map(|row| &row.record.body).collect::<Vec<_>>(), [&json!({ "city": "Thimi" })]);
}

#[test]
fn a_kind_refuses_what_it_cannot_merge() {
    let log = log();
    let why = |found: Result<_, LogError>| match found {
        Err(LogError::Refused(_, why)) => why,
        other => panic!("{other:?}"),
    };
    assert_eq!(why(log.append(&[draft("sum@1", 1, json!({ "city": "Patan" }))]).map(drop)), "city is added up, and it is not a number");
    assert_eq!(why(log.value("note@1", "park:1").map(drop)), "it does not say how its records merge");
}

#[test]
fn a_change_of_the_archetype_is_told() {
    let samples = json!([{ "given": { "city": "Patan" }, "reads": { "city": "Patan" } }]);
    let saved = json!({ "place@1": { "samples": samples, "archetype": { "_tag": "versioned", "of": { "_tag": "categorical" } } } });
    let changed = |kind: RecordKind, saved: &Value| Kinds::new([kind], |_: &Record| Verdict::Yes).unwrap().changed(saved);
    let place = || RecordKind::of::<Place>("place@1").unwrap();
    let versioned = || place().archetype(Archetype::Versioned(Shape::Categorical));
    assert!(changed(versioned(), &saved).is_empty());
    assert!(changed(place(), &saved)[0].contains("no longer merges as it did"));
    assert!(changed(versioned(), &json!({ "place@1": { "samples": samples } }))[0].contains("now says how its records merge"));
}

#[test]
fn a_value_is_brought_up_to_date_and_is_that_of_every_record() {
    let tally = |log: &Log| log.value("visit@1", "park:1").unwrap().value;
    let here = log();
    let visit = |stamp: i64, tag: &str| draft("visit@1", stamp, json!({ "count": stamp, "tags": [tag] }));
    here.append(&(1..=2_000).map(|n| visit(n, "a")).collect::<Vec<_>>()).unwrap();
    assert_eq!(tally(&here), Some(json!({ "count": 2_001_000, "tags": ["a"] })));
    // Of another entity, in order, and late.
    here.append(&[Draft { entity: "park:2".into(), ..visit(3_000, "c") }]).unwrap();
    here.append(&[visit(2_001, "b"), visit(2_002, "a")]).unwrap();
    assert_eq!(tally(&here), Some(json!({ "count": 2_005_003, "tags": ["a", "b"] })));
    let late = here.append(&[visit(0, "z")]).unwrap();
    assert_eq!(tally(&here), Some(json!({ "count": 2_005_003, "tags": ["z", "a", "b"] })));
    here.redact(&late, 4_000).unwrap();
    assert_eq!(tally(&here), Some(json!({ "count": 2_005_003, "tags": ["a", "b"] })));
    // What was kept is not looked for in every record again.
    let time = |f: &dyn Fn()| {
        let from = std::time::Instant::now();
        f();
        from.elapsed()
    };
    here.append(&[visit(5_000, "a")]).unwrap();
    let again = time(&|| drop(tally(&here)));
    here.redact(&here.append(&[visit(5_001, "a")]).unwrap(), 5_002).unwrap();
    let anew = time(&|| drop(tally(&here)));
    println!("one more record: {again:?}, every record: {anew:?}");
    assert!(again * 3 < anew, "{again:?} {anew:?}");
}
