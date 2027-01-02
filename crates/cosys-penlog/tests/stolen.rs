//! Stolen keys, held to the vectors that `@cosys/penlog` made, and in the door of a log.

use std::collections::BTreeSet;
use std::sync::Arc;

use cosys_penlog::*;
use serde_json::{json, Value};

fn said(v: &Verdict) -> String {
    match v {
        Verdict::Yes => "yes".into(),
        Verdict::NotYet => "not yet".into(),
        Verdict::No(why) => format!("no: {why}"),
    }
}

#[test]
fn it_answers_as_the_other_implementation_does() {
    let all: Value = serde_json::from_str(include_str!("../../../packages/penlog/vectors/stolen.json")).unwrap();
    let all = all.as_array().unwrap();
    assert!(!all.is_empty());
    for (n, case) in all.iter().enumerate() {
        let keys = StolenKeys::new(|r| if ["ana", "bo", "paper"].contains(&r.author.as_str()) { Verdict::Yes } else { Verdict::No("may not report".into()) });
        let records: Vec<Record> = case["records"].as_array().unwrap().iter().map(|x| {
            let mut whole = x.clone();
            whole.as_object_mut().unwrap().extend(json!({ "stamp": 1, "entity": "", "body": {} }).as_object().unwrap().clone());
            Record::from_json(&whole).unwrap()
        }).collect();
        let answers: Vec<String> = records.iter().map(|r| {
            let answer = keys.may_write(r, |_| Verdict::Yes);
            if answer == Verdict::Yes {
                keys.learn([r]);
            }
            said(&answer)
        }).collect();
        assert_eq!(json!(answers), case["answers"], "{n}");
        let settled: Vec<Value> = records.iter().map(|r| match keys.settled(r) {
            Some(Settled::Counts) => json!("counts"),
            Some(Settled::Refused) => json!("refused"),
            None => Value::Null,
        }).collect();
        assert_eq!(json!(settled), case["settled"], "{n}");
    }
}

fn signer(n: u8) -> MemorySigner {
    MemorySigner::from_secret([n; 32])
}
fn key(n: u8) -> String {
    signer(n).author().iter().map(|b| format!("{b:02x}")).collect()
}

struct Notes(StolenKeys);
impl Door for Notes {
    fn may_write(&self, _: &Record) -> Verdict {
        Verdict::Yes
    }
    fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
        Ok(content)
    }
    fn stolen(&self) -> Option<&StolenKeys> {
        Some(&self.0)
    }
}

/// A device with its stores, so that it can be opened again.
struct Device(u8, Arc<MemoryEngine>, Arc<MemoryVault>);
impl Device {
    fn new(n: u8) -> Device {
        Device(n, Arc::default(), Arc::default())
    }
    fn open(&self) -> Log {
        let paper = key(9);
        let may = move |r: &Record| if r.author == paper { Verdict::Yes } else { Verdict::No("may not report".into()) };
        Log::open(Parts {
            engine: Box::new(self.1.clone()),
            vault: Box::new(self.2.clone()),
            door: Box::new(Notes(StolenKeys::new(may))),
            signer: Some(Box::new(signer(self.0))),
            interest: None,
        })
        .unwrap()
    }
}

fn note(text: &str) -> Draft {
    Draft { concept: "note@1".into(), stamp: 1, entity: "thing".into(), refs: vec![], body: json!({ "text": text }) }
}
fn report(counts: &[&String], refuses: &[&String]) -> Draft {
    let set = |ids: &[&String]| ids.iter().map(|id| (*id).clone()).collect::<BTreeSet<_>>();
    let refs = report_of(&key(2), &set(counts), &set(refuses)).remove(0);
    Draft { concept: STOLEN_KEY.into(), stamp: 2, entity: "".into(), refs, body: json!({}) }
}
fn level(logs: &[&Log], remote: &MemoryRemote) {
    for _ in 0..2 {
        for log in logs { log.push(remote).unwrap(); }
        for log in logs { log.pull(remote, None).unwrap(); }
    }
}
/// By every way of reading: all of it, and by the index.
fn texts(log: &Log) -> Vec<String> {
    let text = |rows: Vec<Row>| {
        let mut out: Vec<String> = rows.iter().filter(|r| r.content == Content::Open).map(|r| r.record.body["text"].as_str().unwrap().to_owned()).collect();
        out.sort();
        out
    };
    let all = text(log.scan(&Scan { concepts: Some(vec!["note@1".into()]), ..Scan::default() }).unwrap());
    assert_eq!(text(log.heads("note@1", "thing").unwrap().rows), all);
    all
}

#[test]
fn what_was_held_stays_and_what_comes_later_waits_to_be_counted() {
    let (p, a, b) = (Device::new(9).open(), Device::new(1).open(), Device::new(2).open());
    let (ours, theirs) = (MemoryRemote::default(), MemoryRemote::default());
    let early = b.append(&[note("early")]).unwrap();
    level(&[&b, &a, &p], &ours);
    a.accept(&b.keys(&early).unwrap()).unwrap();
    let (held, _) = p.signed_by(&key(2)).unwrap();
    assert_eq!(held, early.iter().cloned().collect());
    p.append(&[report(&[&early[0]], &[])]).unwrap();
    level(&[&p, &a], &ours);
    let late = b.append(&[note("late")]).unwrap();
    b.redact(&early, 3).unwrap();
    b.push(&theirs).unwrap();
    assert_eq!(a.pull(&theirs, None).unwrap().waiting.len(), 2);
    assert_eq!(texts(&a), ["early"]);
    p.append(&[report(&[&late[0]], &[])]).unwrap();
    level(&[&p, &a], &ours);
    assert_eq!(a.pull(&theirs, None).unwrap().waiting.len(), 1);
    a.accept(&b.keys(&late).unwrap()).unwrap();
    assert_eq!(texts(&a), ["early", "late"]);
    assert!(b.append(&[report(&[], &[])]).is_err());
}

#[test]
fn a_refused_record_closes_and_a_refused_erasure_is_undone_with_the_key_of_a_backup() {
    let of_a = Device::new(1);
    let (p, a, b) = (Device::new(9).open(), of_a.open(), Device::new(2).open());
    let remote = MemoryRemote::default();
    let ids = b.append(&[note("kept"), note("forged")]).unwrap();
    level(&[&b, &a, &p], &remote);
    let backup = b.keys(&ids).unwrap();
    a.accept(&backup).unwrap();
    assert_eq!(texts(&a), ["forged", "kept"]);
    b.redact(&ids[..1], 3).unwrap();
    level(&[&b, &a, &p], &remote);
    assert_eq!(texts(&a), ["forged"]);
    assert_eq!(a.accept(&backup).unwrap().taken, 1);
    let moved = a.scan(&Scan { concepts: Some(vec![KEY_MOVE.into()]), ..Scan::default() }).unwrap().remove(0).record.id;
    p.append(&[report(&[&ids[0]], &[&moved, &ids[1]])]).unwrap();
    level(&[&p, &a], &remote);
    assert!(texts(&a).is_empty());
    a.accept(&backup).unwrap();
    assert_eq!(texts(&a), ["kept"]);
    drop(a);
    let a = of_a.open();
    assert_eq!(texts(&a), ["kept"]);
    // Opened anew with nothing noted, it comes to the same.
    a.settle().unwrap();
    assert_eq!(texts(&a), ["kept"]);
    // Counted after all, the erasure closes it again, and the other opens.
    p.append(&[report(&[&moved, &ids[1]], &[])]).unwrap();
    level(&[&p, &a], &remote);
    assert_eq!(texts(&a), ["forged"]);
    assert!(of_a.2.get(&ids[..1]).unwrap().is_empty());
}

#[test]
fn whoever_reports_goes_by_the_report_at_once() {
    let (p, b) = (Device::new(9).open(), Device::new(2).open());
    let (ours, theirs) = (MemoryRemote::default(), MemoryRemote::default());
    let forged = b.append(&[note("forged")]).unwrap();
    level(&[&b, &p], &ours);
    p.accept(&b.keys(&forged).unwrap()).unwrap();
    assert_eq!(texts(&p), ["forged"]);
    p.append(&[report(&[], &[&forged[0]])]).unwrap();
    b.append(&[note("late")]).unwrap();
    b.push(&theirs).unwrap();
    assert_eq!(p.pull(&theirs, None).unwrap().waiting.len(), 1);
    assert!(texts(&p).is_empty());
}
