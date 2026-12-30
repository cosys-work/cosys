//! Membership, held to the vectors that `@cosys/penlog` made, and in the door of a log.

use std::cmp::Ordering;
use std::collections::BTreeSet;
use std::sync::Arc;

use cosys_penlog::*;
use serde_json::{json, Value};

fn text(x: &Value) -> &str {
    x.as_str().unwrap()
}
fn set(x: &Value) -> BTreeSet<String> {
    x.as_array().unwrap().iter().map(|x| text(x).to_owned()).collect()
}
fn said(v: &Verdict) -> String {
    match v {
        Verdict::Yes => "yes".into(),
        Verdict::NotYet => "not yet".into(),
        Verdict::No(why) => format!("no: {why}"),
    }
}
fn record(x: &Value) -> Record {
    let mut whole = x.clone();
    let rest = json!({ "stamp": 1, "entity": "", "body": {} });
    whole.as_object_mut().unwrap().extend(rest.as_object().unwrap().clone());
    Record::from_json(&whole).unwrap()
}

#[test]
fn it_answers_as_the_other_implementation_does_in_any_order() {
    let all: Value = serde_json::from_str(include_str!("../../../packages/penlog/vectors/members.json")).unwrap();
    for (n, case) in all.as_array().unwrap().iter().enumerate() {
        let changes: Vec<Record> = case["changes"].as_array().unwrap().iter().map(record).collect();
        let groups = Groups::new(|_, _| true);
        let answers: Vec<String> = changes.iter().map(|r| said(&groups.may_write(r))).collect();
        assert_eq!(json!(answers), case["answers"], "{n}");
        // Backwards, each but the last waits for one that is not here.
        let backwards = Groups::new(|_, _| true);
        backwards.learn(changes.iter().rev());
        for epoch in case["epochs"].as_array().unwrap() {
            for groups in [&groups, &backwards] {
                let found = groups.epoch(epoch["of"].as_array().unwrap().iter().map(text)).unwrap();
                assert_eq!(found.members, set(&epoch["members"]), "{n}");
                assert_eq!(found.managers, set(&epoch["managers"]), "{n}");
                assert_eq!(found.heads, set(&epoch["heads"]), "{n}");
                let now = groups.now(&found.group).unwrap();
                assert!(now >= found, "{n}");
            }
        }
    }
}

struct Members(Groups);
impl Door for Members {
    fn may_write(&self, record: &Record) -> Verdict {
        self.0.may_write(record)
    }
    fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
        Ok(content)
    }
}

#[test]
fn a_log_takes_what_members_wrote_and_two_changes_made_apart() {
    let key = |n: u8| MemorySigner::from_secret([n; 32]).author().iter().map(|b| format!("{b:02x}")).collect::<String>();
    let (ana, bina, eve) = (key(1), key(2), key(3));
    let door = Arc::new(Members(Groups::new({
        let ana = ana.clone();
        move |_, by| by == ana
    })));
    struct Shared(Arc<Members>);
    impl Door for Shared {
        fn may_write(&self, record: &Record) -> Verdict {
            self.0.may_write(record)
        }
        fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
            Ok(content)
        }
    }
    let open = |n: u8, engine: Arc<MemoryEngine>| {
        Log::open(Parts {
            engine: Box::new(engine),
            vault: Box::new(MemoryVault::default()),
            door: Box::new(Shared(door.clone())),
            signer: Some(Box::new(MemorySigner::from_secret([n; 32]))),
            interest: None,
        })
        .unwrap()
    };
    let engine = Arc::new(MemoryEngine::default());
    let (a, b, e) = (open(1, engine.clone()), open(2, engine.clone()), open(3, engine));
    let draft = |concept: &str, refs| Draft { concept: concept.into(), stamp: 1, entity: "thing".into(), refs, body: json!({}) };
    let groups = &door.0;
    let only = |who: &str| BTreeSet::from([who.to_owned()]);

    let begins = Changes { manages: only(&bina), ..Changes::default() };
    let start = a.append(&[draft(MEMBERSHIP, begins.refs(None))]).unwrap().remove(0);
    let first = groups.now(&start).unwrap();
    assert_eq!(first.managers, BTreeSet::from([ana, bina.clone()]));
    b.append(&[draft("note@1", first.refs())]).unwrap();
    assert!(e.append(&[draft("note@1", first.refs())]).is_err());
    assert!(b.append(&[draft("note@1", vec![])]).is_err());

    let adds = Changes { adds: only(&eve), ..Changes::default() };
    let removes = Changes { removes: only(&bina), ..Changes::default() };
    let one = b.append(&[draft(MEMBERSHIP, adds.refs(Some(&first)))]).unwrap().remove(0);
    let two = a.append(&[draft(MEMBERSHIP, removes.refs(Some(&first)))]).unwrap().remove(0);
    let (one, two) = (groups.epoch([one.as_str()]).unwrap(), groups.epoch([two.as_str()]).unwrap());
    assert_eq!(one.partial_cmp(&two), None);
    assert_eq!(first.partial_cmp(&two), Some(Ordering::Less));
    let now = groups.now(&start).unwrap();
    assert!(now > one && now > two);
    // Bina was out by then, and lets nobody in. As of the epoch that Bina knew, Eve belongs.
    assert!(!now.members.contains(&eve) && one.members.contains(&eve));
    e.append(&[draft("note@1", one.refs())]).unwrap();
    assert!(e.append(&[draft("note@1", now.refs())]).is_err());

    // Eve's own group is not one that this log takes.
    let own = e.append(&[draft(MEMBERSHIP, Changes::default().refs(None))]);
    assert!(matches!(own, Err(LogError::NotYet(_))));
}
