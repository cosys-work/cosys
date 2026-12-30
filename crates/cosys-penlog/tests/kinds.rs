//! Kinds made from Rust types, held to the same file as those of `@cosys/penlog`.

use cosys_penlog::{Content, Draft, Kinds, Log, LogError, MemoryEngine, MemorySigner, MemoryVault, Parts, Record, RecordKind, Scan, Verdict, MEMBERSHIP};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

fn roof() -> String {
    "roof".into()
}

#[derive(Serialize, Deserialize)]
struct Reading {
    degrees: f64,
    #[serde(default = "roof")]
    place: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rows: Option<Vec<Row>>,
}
#[derive(Serialize, Deserialize)]
struct Row {
    n: i64,
}

fn yes(_: &Record) -> Verdict {
    Verdict::Yes
}
fn reading() -> RecordKind {
    RecordKind::of::<Reading>("reading@1").unwrap()
}
fn log(kinds: impl IntoIterator<Item = RecordKind>) -> Log {
    Log::open(Parts {
        engine: Box::new(MemoryEngine::default()),
        vault: Box::new(MemoryVault::default()),
        door: Box::new(Kinds::new(kinds, yes).unwrap()),
        signer: Some(Box::new(MemorySigner::from_secret([7; 32]))),
        interest: None,
    })
    .unwrap()
}
fn draft(concept: &str, body: Value) -> Draft {
    Draft { concept: concept.into(), stamp: 1, entity: "sensor:1".into(), refs: vec![], body }
}
fn refusal(log: &Log, given: Draft) -> String {
    match log.append(&[given]) {
        Err(LogError::Refused(_, why)) => why,
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_type_is_what_the_door_reads() {
    let log = log([reading()]);
    log.append(&[draft("reading@1", json!({ "degrees": 20.5 }))]).unwrap();
    let rows = log.scan(&Scan::default()).unwrap();
    assert_eq!((rows.len(), &rows[0].content), (1, &Content::Open));
    assert_eq!(rows[0].record.body, json!({ "degrees": 20.5, "place": "roof" }));
    assert!(refusal(&log, draft("reading@1", json!({ "degrees": "warm" }))).contains("expected f64"));
    assert!(refusal(&log, draft("note@1", json!("a"))).contains("not known here"));
}

#[test]
fn a_field_the_type_does_not_know_is_refused_unless_the_kind_drops_it() {
    let given = json!({ "degrees": 1, "rows": [{ "n": 1 }, { "n": 2, "unit": "C" }], "note": "a" });
    let why = reading().read(&given).unwrap_err();
    assert!(why.contains("note") && why.contains("rows.1.unit") && why.contains("left out"), "{why}");
    let read = reading().drops_unknown().read(&given).unwrap();
    assert_eq!(read, json!({ "degrees": 1.0, "place": "roof", "rows": [{ "n": 1 }, { "n": 2 }] }));
}

#[test]
fn a_rule_says_what_a_type_cannot() {
    let warm = |r: &Reading| if r.degrees > 0.0 { Ok(()) } else { Err("degrees: below zero".to_owned()) };
    let log = log([RecordKind::checked("reading@1", warm).unwrap()]);
    assert_eq!(refusal(&log, draft("reading@1", json!({ "degrees": -1 }))), "degrees: below zero");
    log.append(&[draft("reading@1", json!({ "degrees": 1 }))]).unwrap();
}

#[test]
fn a_kind_has_a_version_and_a_name_of_its_own() {
    for name in ["reading", "reading@", "reading@0", "reading@01", "a b@1", "@1", "a@1@2"] {
        assert!(RecordKind::of::<Reading>(name).is_err(), "{name}");
    }
    assert!(Kinds::new([reading(), reading()], yes).is_err());
}

#[test]
fn changes_of_membership_are_let_in_with_an_empty_body() {
    let log = log([reading()]);
    log.append(&[draft(MEMBERSHIP, json!({}))]).unwrap();
    assert!(refusal(&log, draft(MEMBERSHIP, json!({ "note": "a" }))).contains("empty"));
}

#[test]
fn what_was_saved_in_typescript_is_read_alike_here() {
    let saved: Value = serde_json::from_str(include_str!("../../../packages/penlog/vectors/kinds.json")).unwrap();
    assert!(saved["reading@1"]["samples"].as_array().unwrap().len() > 8);
    let changed = |kinds: Vec<RecordKind>| Kinds::new(kinds, yes).unwrap().changed(&saved);
    assert_eq!(changed(vec![reading()]), Vec::<String>::new());
    // A type that takes something else, a kind that is gone, and one that is new.
    assert!(!changed(vec![reading().drops_unknown()]).is_empty());
    assert!(changed(vec![])[0].contains("is gone"));
    let more = changed(vec![reading(), RecordKind::of::<Row>("row@1").unwrap()]);
    assert_eq!(more, ["row@1 is new: save it"]);
}

#[test]
fn a_record_that_ends_another_needs_a_kind_that_says_so() {
    assert!(refusal(&log([reading()]), draft("reading@1", Value::Null)).contains("invalid type"));
    log([reading().deletable()]).append(&[draft("reading@1", Value::Null)]).unwrap();

    let one = json!([{ "given": { "degrees": 1.0, "place": "roof" }, "reads": { "degrees": 1.0, "place": "roof" } }]);
    let (plain, ended) = (json!({ "reading@1": { "samples": one } }), json!({ "reading@1": { "samples": one, "delete": true } }));
    let kinds = |k: RecordKind| Kinds::new([k], yes).unwrap();
    assert!(kinds(reading().deletable()).changed(&ended).is_empty());
    assert!(kinds(reading()).changed(&ended)[0].contains("no longer lets"));
    assert!(kinds(reading().deletable()).changed(&plain)[0].contains("now lets"));
}

#[test]
fn a_null_that_the_type_does_not_write_back_is_named_as_left_out() {
    let why = refusal(&log([reading()]), draft("reading@1", json!({ "degrees": 1.0, "rows": null })));
    assert!(why.contains("rows would be left out, since reading@1 does not keep it"), "{why}");
}
