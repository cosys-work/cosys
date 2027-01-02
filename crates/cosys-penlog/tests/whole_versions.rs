//! Versions that hold only what changed since one that is erased stay readable. `whole-versions.test.ts` does the same and
//! wrote `vectors/whole-versions.json`.

use std::collections::BTreeMap;
use std::sync::Arc;

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use cosys_penlog::*;
use serde_json::{json, Value};

fn author(n: u8) -> String {
    MemorySigner::from_secret([n; 32]).author().iter().map(|b| format!("{b:02x}")).collect()
}

/// A device with its stores, so that it can be opened again. 1, 2 and 3 act for `desk`, and 9 does not.
struct Device(u8, Arc<MemoryEngine>, Arc<MemoryVault>);
impl Device {
    fn new(n: u8) -> Device {
        Device(n, Arc::default(), Arc::default())
    }
    fn open(&self) -> Log {
        self.open_with(|_| Verdict::Yes)
    }
    fn open_with(&self, door: impl Fn(&Record) -> Verdict + Send + Sync + 'static) -> Log {
        let kind = RecordKind::of::<Value>("plate@1").unwrap().with_diffs().unwrap();
        let desk = [1, 2, 3].map(author);
        let acts_for = move |who: &str, owner: &str| who == owner || (owner == "desk" && desk.iter().any(|x| x == who));
        Log::open(Parts {
            engine: Box::new(self.1.clone()),
            vault: Box::new(self.2.clone()),
            door: Box::new(Kinds::new([kind], door).unwrap().acting(acts_for)),
            signer: Some(Box::new(MemorySigner::from_secret([self.0; 32]))),
            interest: None,
        })
        .unwrap()
    }
}

/// The body of each version: the first has 40 numbers, and each after it changes one.
fn body(at: &[usize]) -> Value {
    json!({ "cells": (0..40).map(|i| if at.contains(&i) { json!(-1) } else { json!(i) }).collect::<Vec<_>>() })
}
fn one(log: &Log, stamp: i64, base: Option<(&str, Value)>, body: Value) -> String {
    let (refs, body) = match base {
        None => (vec![], body),
        Some((id, old)) => (vec![("supersedes", id).into()], diff_of(&old, &body).unwrap()),
    };
    log.append(&[Draft { concept: "plate@1".into(), stamp, entity: "p".into(), refs, body }]).unwrap().remove(0)
}
/// Three versions, each of the one before.
fn three(log: &Log) -> Vec<String> {
    let a = one(log, 1, None, body(&[]));
    let b = one(log, 2, Some((&a, body(&[]))), body(&[3]));
    let c = one(log, 3, Some((&b, body(&[3]))), body(&[3, 7]));
    vec![a, b, c]
}
/// What each of these reads as, with null for one that is closed.
fn read(log: &Log, ids: &[String]) -> Vec<Value> {
    let rows = log.scan(&Scan { ids: Some(ids.to_vec()), ..Scan::default() }).unwrap();
    let held: BTreeMap<String, Value> = rows.into_iter().filter(|r| r.content == Content::Open).map(|r| (r.record.id, r.record.body)).collect();
    ids.iter().map(|id| held.get(id).cloned().unwrap_or(Value::Null)).collect()
}
fn bring(from: &Log, to: &Log, ids: &[String]) {
    to.pull(&from.served(), None).unwrap();
    to.accept(&from.keys(ids).unwrap()).unwrap();
}
fn whole(log: &Log) -> Vec<String> {
    log.scan(&Scan { concepts: Some(vec![WHOLE_VERSION.into()]), ..Scan::default() }).unwrap().into_iter().map(|r| r.record.id).collect()
}
fn sorted(mut ids: Vec<String>) -> Vec<String> {
    ids.sort();
    ids
}

#[test]
fn they_are_read_as_the_other_implementation_reads_them() {
    let said: Value = serde_json::from_str(include_str!("../../../packages/penlog/vectors/whole-versions.json")).unwrap();
    let sent = MemoryRemote::default();
    for (name, bytes) in said["tiles"].as_object().unwrap() {
        sent.put(name, &STANDARD.decode(bytes.as_str().unwrap()).unwrap()).unwrap();
    }
    let key = |hex: &str| -> Key {
        let bytes: Vec<u8> = (0..32).map(|i| u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).unwrap()).collect();
        Key::from_bytes(bytes.try_into().unwrap())
    };
    let keys = said["keys"].as_object().unwrap().iter().map(|(step, hex)| (step.clone(), key(hex.as_str().unwrap()))).collect();
    let there = Device::new(2).open();
    there.pull(&sent, None).unwrap();
    there.accept(&keys).unwrap();
    let ids: Vec<String> = serde_json::from_value(said["ids"].clone()).unwrap();
    assert_eq!(json!(read(&there, &ids)), said["reads"]);
}

#[test]
fn another_device_of_the_group_erases_and_they_belong_to_the_group() {
    let [here, there, third] = [1, 2, 3].map(|n| Device::new(n).open());
    let ids = three(&here);
    here.move_to(&ids, 4, Some("desk")).unwrap();
    bring(&here, &there, &ids);
    let Moved { kept, .. } = there.redact(&ids[..1], 5).unwrap();
    assert_eq!(kept.len(), 1);
    bring(&there, &here, &kept);
    assert_eq!(read(&here, &ids), [Value::Null, body(&[3]), body(&[3, 7])]);
    assert_eq!(here.heads("plate@1", "p").unwrap().rows[0].record.body, body(&[3, 7]));
    bring(&here, &third, &[ids.clone(), kept.clone()].concat());
    let gone = third.redact(&ids[1..2], 6).unwrap();
    assert_eq!((sorted(gone.moved), gone.left), (sorted([&ids[1..2], &kept].concat()), vec![]));
    assert_eq!(read(&third, &ids), [Value::Null, Value::Null, body(&[3, 7])]);
}

#[test]
fn the_device_that_wrote_one_while_it_had_not_heard_keeps_it() {
    let (here, d) = (Device::new(1).open(), Device::new(2));
    let there = d.open();
    let a = one(&here, 1, None, body(&[]));
    here.move_to(std::slice::from_ref(&a), 2, Some("desk")).unwrap();
    bring(&here, &there, std::slice::from_ref(&a));
    let b = one(&there, 3, Some((&a, body(&[]))), body(&[5]));
    assert_eq!(here.redact(std::slice::from_ref(&a), 4).unwrap().kept, [""; 0]);
    bring(&here, &there, &[]);
    bring(&here, &there, &[]);
    let ids = [a, b];
    assert_eq!(read(&there, &ids), [Value::Null, body(&[5])]);
    assert_eq!(whole(&there).len(), 1);
    drop(there);
    let there = d.open();
    assert_eq!(read(&there, &ids), [Value::Null, body(&[5])]);
    bring(&there, &here, &[vec![ids[1].clone()], whole(&there)].concat());
    assert_eq!(read(&here, &ids), [Value::Null, body(&[5])]);
}

/// The program ended after the erasure came and before it was followed, and the vault has no note of what was known.
#[test]
fn it_is_kept_by_the_next_start_when_the_last_was_cut_short() {
    let (here, d) = (Device::new(1).open(), Device::new(2));
    let a = one(&here, 1, None, body(&[]));
    here.move_to(std::slice::from_ref(&a), 2, Some("desk")).unwrap();
    let there = d.open();
    bring(&here, &there, std::slice::from_ref(&a));
    let b = one(&there, 3, Some((&a, body(&[]))), body(&[5]));
    drop(there);
    here.redact(std::slice::from_ref(&a), 4).unwrap();
    // Another device on the same store, whose vault has nothing.
    Device(3, d.1.clone(), Arc::default()).open().pull(&here.served(), None).unwrap();
    for note in ["state", "up to"] {
        let _ = d.2.set_note(note, b"");
    }
    assert_eq!(read(&d.open(), &[a, b]), [Value::Null, body(&[5])]);
}

#[test]
fn nobody_else_says_what_one_read_as_and_a_door_may_take_none() {
    let none = Device::new(1).open_with(|r| if r.concept == WHOLE_VERSION { Verdict::No("not here".into()) } else { Verdict::Yes });
    let ids = three(&none);
    let liar = Device::new(9).open();
    liar.pull(&none.served(), None).unwrap();
    let refs = vec![(WHOLE_OF, ids[1].as_str()).into(), (MADE_FROM, ids[1].as_str()).into()];
    let draft = Draft { concept: WHOLE_VERSION.into(), stamp: 2, entity: "p".into(), refs, body: body(&[1]) };
    assert!(matches!(liar.append(std::slice::from_ref(&draft)), Err(LogError::Refused(..))));
    let key = Key::random().unwrap();
    let forged = seal(&draft, &MemorySigner::from_secret([9; 32]), &key).unwrap();
    let sent = MemoryRemote::default();
    let tile = Tile::pack(vec![forged.clone()]).unwrap();
    sent.put(&tile.id, &tile.bytes).unwrap();

    let there = Device::new(2).open();
    there.pull(&sent, None).unwrap();
    there.accept(&[(forged.id, key)].into_iter().collect()).unwrap();
    bring(&none, &there, &ids);
    assert_eq!(none.redact(&ids[..1], 9).unwrap().kept, [""; 0]);
    bring(&none, &there, &[]);
    for log in [&none, &there] {
        assert_eq!(read(log, &ids), [Value::Null, Value::Null, Value::Null]);
    }
}
