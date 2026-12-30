//! Seals, held to the vectors that `@cosys/penlog` made, and in the door of a log.

use std::collections::BTreeSet;
use std::sync::Arc;

use cosys_penlog::*;
use serde_json::{json, Value};

fn text(x: &Value) -> &str {
    x.as_str().unwrap()
}
fn list(x: &Value) -> impl DoubleEndedIterator<Item = &Value> {
    x.as_array().unwrap().iter()
}
fn set(xs: &[&str]) -> BTreeSet<String> {
    xs.iter().map(|x| (*x).to_owned()).collect()
}
fn verdict(v: &Verdict) -> String {
    match v {
        Verdict::Yes => "yes".into(),
        Verdict::NotYet => "not yet".into(),
        Verdict::No(why) => format!("no: {why}"),
    }
}
fn said(x: Option<Said>) -> Value {
    match x {
        None => Value::Null,
        Some(Said::Counts) => "counts".into(),
        Some(Said::Refused) => "refused".into(),
        Some(Said::Contested) => "contested".into(),
    }
}
fn record(x: &Value) -> Record {
    let mut whole = x.clone();
    whole.as_object_mut().unwrap().extend(json!({ "entity": "", "body": {} }).as_object().unwrap().clone());
    Record::from_json(&whole).unwrap()
}

const SIGNERS: [&str; 3] = ["ana", "bo", "cy"];
const NOTES: [&str; 6] = ["n1", "n2", "n3", "n4", "n5", "n6"];

fn seals() -> Seals {
    Seals::new(|of| (of == "office").then(|| Quorum::new(set(&SIGNERS), 2).unwrap()))
}

#[test]
fn they_answer_as_the_other_implementation_does_in_any_order() {
    let witnesses = Witnesses::new(set(&["wen", "xi", "yu", "ana", "eve"]), 2).unwrap();
    let all: Value = serde_json::from_str(include_str!("../../../packages/penlog/vectors/seals.json")).unwrap();
    assert_eq!(list(&all).count(), 60);
    for (n, case) in list(&all).enumerate() {
        let records: Vec<Record> = list(&case["records"]).map(record).collect();
        let (forwards, backwards) = (seals(), seals());
        let answers: Vec<String> = records.iter().map(|r| verdict(&forwards.may_write(r))).collect();
        assert_eq!(json!(answers), case["answers"], "{n}");
        backwards.learn(records.iter().rev());
        for seals in [&forwards, &backwards] {
            let ids: Vec<&str> = list(&case["seals"]).map(text).collect();
            let mut counting: Vec<&str> = ids.iter().copied().filter(|id| seals.is_counting(id)).collect();
            counting.sort_unstable();
            assert_eq!(json!(counting), case["counting"], "{n}");
            assert_eq!(json!(NOTES.map(|x| said(seals.now("office", x)))), case["now"], "{n}");
            let sealed = seals.sealed("office");
            assert_eq!(json!({ "heads": sealed.heads, "counts": sealed.counts, "refuses": sealed.refuses }), case["sealed"], "{n}");
            assert_eq!(json!(seals.signed_apart("office").keys().collect::<Vec<_>>()), case["apart"], "{n}");
            for (i, id) in ids.iter().enumerate() {
                assert_eq!(json!(NOTES.map(|x| said(seals.as_of(id, x)))), case["asOf"][i], "{n}");
                assert_eq!(json!(SIGNERS.map(|who| seals.may_agree(who, id).is_ok())), case["mayAgree"][i], "{n}");
                let left = seals.left_out(id, &witnesses);
                let left: Vec<Value> = left.iter().map(|x| json!({ "record": x.record, "stamps": x.stamps })).collect();
                assert_eq!(json!(left), case["leftOut"][i], "{n}");
            }
        }
    }
}

#[test]
fn rules_that_an_app_adds_answer_as_the_other_implementation_does() {
    let all: Value = serde_json::from_str(include_str!("../../../packages/penlog/vectors/seals.json")).unwrap();
    let want: Value = serde_json::from_str(include_str!("../../../packages/penlog/vectors/seal-rules.json")).unwrap();
    assert_eq!(list(&want).count(), 60);
    for (case, want) in list(&all).zip(list(&want)) {
        let seals = || {
            seals()
                .with_rule("signers only", |s| match SIGNERS.contains(&s.author) {
                    true => Ok(()),
                    false => Err("its author is no signer".into()),
                })
                .with_rule("short", |s| match [s.counts, s.refuses, &s.before.counts, &s.before.refuses].into_iter().flatten().collect::<BTreeSet<_>>().len() {
                    0..=3 => Ok(()),
                    _ => Err("it says more than three things".into()),
                })
        };
        let records: Vec<Record> = list(&case["records"]).map(record).collect();
        let (forwards, backwards) = (seals(), seals());
        backwards.learn(records.iter().rev());
        for seals in [forwards, backwards] {
            assert_eq!(json!(records.iter().map(|r| verdict(&seals.may_write(r))).collect::<Vec<_>>()), *want);
        }
    }
}

#[test]
fn a_quorum_that_half_could_meet_cannot_be_made() {
    let made = |among: &[&str], need| Quorum::new(among.iter().map(|x| (*x).to_owned()), need).map(drop);
    assert_eq!(made(&["a", "b"], 1), Err(QuorumError::NotMost { need: 1, among: 2 }));
    assert_eq!(made(&["a", "b", "c", "d"], 2), Err(QuorumError::NotMost { need: 2, among: 4 }));
    assert_eq!(made(&["a", "a"], 2), Err(QuorumError::Never { need: 2, among: 1 }));
    assert_eq!(made(&["a"], 0), Err(QuorumError::Never { need: 0, among: 1 }));
    assert_eq!([made(&["a", "a"], 1), made(&["a", "b", "c"], 2)], [Ok(()), Ok(())]);
    assert!(Witnesses::new(["a".to_owned(), "b".into()], 1).is_ok());
    assert!(Witnesses::new([], 1).is_err());
}

struct Judged(Arc<Seals>);
impl Door for Judged {
    fn may_write(&self, record: &Record) -> Verdict {
        self.0.may_write(record)
    }
    fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
        Ok(content)
    }
}

#[test]
fn a_log_learns_the_seals_that_come_through_its_door() {
    let key = |n: u8| MemorySigner::from_secret([n; 32]).author().iter().map(|b| format!("{b:02x}")).collect::<String>();
    let (ana, bo) = (key(1), key(2));
    let two = Quorum::new([ana, bo.clone()], 2).unwrap();
    let seals = Arc::new(Seals::new(move |_| Some(two.clone())));
    let engine = Arc::new(MemoryEngine::default());
    let open = |n: u8| {
        Log::open(Parts {
            engine: Box::new(engine.clone()),
            vault: Box::new(MemoryVault::default()),
            door: Box::new(Judged(seals.clone())),
            signer: Some(Box::new(MemorySigner::from_secret([n; 32]))),
            interest: None,
        })
        .unwrap()
    };
    let write = |log: &Log, concept: &str, refs| {
        let draft = Draft { concept: concept.into(), stamp: 1, entity: "thing".into(), refs, body: json!({}) };
        log.append(&[draft]).map(|ids| ids[0].clone())
    };
    let (a, b) = (open(1), open(2));
    let (good, bad) = (write(&a, "note@1", vec![]).unwrap(), write(&b, "note@1", vec![("about", "x").into()]).unwrap());
    let says = SealedList { counts: set(&[&good]), refuses: set(&[&bad]), ..SealedList::default() };
    let seal = write(&a, SEAL, says.refs("month")).unwrap();
    assert_eq!(seals.now("month", &good), None);
    assert_eq!(seals.may_agree(&bo, &seal), Ok(()));
    write(&b, STAMP, Stamps { agrees: set(&[&seal]), ..Stamps::default() }.refs("month")).unwrap();
    assert_eq!((seals.now("month", &good), seals.now("month", &bad)), (Some(Said::Counts), Some(Said::Refused)));
    // A later seal can't take back what an earlier one said.
    let back = SealedList { heads: set(&[&seal]), counts: set(&[&bad]), ..SealedList::default() };
    assert!(matches!(write(&a, SEAL, back.refs("month")), Err(LogError::Refused(..))));
}
