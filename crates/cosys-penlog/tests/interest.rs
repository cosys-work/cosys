//! Logs that take only some of what there is.

use std::cell::Cell;
use std::collections::BTreeSet;
use std::sync::Arc;

use cosys_penlog::*;
use proptest::prelude::*;
use serde_json::json;

struct Any;
impl Door for Any {
    fn may_write(&self, _: &Record) -> Verdict {
        Verdict::Yes
    }
    fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
        Ok(content)
    }
}

/// An engine that a second log can be opened on, as an app does when it starts again.
#[derive(Clone, Default)]
struct Shared(Arc<MemoryEngine>);
impl Engine for Shared {
    fn read(&self, keys: &[String]) -> Result<Vec<Option<Vec<u8>>>, EngineError> {
        self.0.read(keys)
    }
    fn range(&self, prefix: &str) -> Result<Vec<Entry>, EngineError> {
        self.0.range(prefix)
    }
    fn write(&self, entries: &[Entry]) -> Result<(), EngineError> {
        self.0.write(entries)
    }
}

fn log(engine: &Shared, interest: Option<Interest>) -> Log {
    let parts = Parts {
        engine: Box::new(engine.clone()),
        vault: Box::new(MemoryVault::default()),
        door: Box::new(Any),
        signer: Some(Box::new(MemorySigner::from_secret([1; 32]))),
        interest,
    };
    Log::open(parts).unwrap()
}
fn draft(concept: &str, stamp: i64, target: Option<&str>) -> Draft {
    let refs = target.map(|t| ("after", t).into()).into_iter().collect();
    Draft { concept: concept.into(), stamp, entity: "e".into(), refs, body: json!({ "n": stamp }) }
}
fn held(log: &Log) -> BTreeSet<String> {
    log.scan(&Scan::default()).unwrap().into_iter().map(|row| row.record.id).collect()
}
fn concepts(names: &[&str]) -> Option<Interest> {
    Some(Interest::new(names.iter().copied(), []))
}

/// Counts the tiles read. It is listed whole each time, as S3 is.
struct Listed<'s>(&'s MemoryRemote, Cell<usize>);
impl Source for Listed<'_> {
    fn list(&self) -> Result<Vec<String>, String> {
        self.0.list()
    }
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
        self.1.set(self.1.get() + 1);
        self.0.get(name)
    }
}

const NAMES: [&str; 3] = ["a@1", "b@1", "c@1"];

proptest! {
    #![proptest_config(ProptestConfig::with_cases(48))]
    #[test]
    fn a_log_takes_all_it_asked_for_whichever_way_that_is_changed(
        steps in prop::collection::vec((0usize..3, prop::option::of((0u8..8, prop::option::of(0usize..6))), any::<bool>()), 1..14)
    ) {
        let (from, remote) = (log(&Shared::default(), None), MemoryRemote::default());
        let listed = Listed(&remote, Cell::default());
        let served = from.served();
        let sources: [&dyn Source; 3] = [&served, &remote, &listed];
        let engines: [Shared; 3] = Default::default();
        let mut places: [Option<Place>; 3] = Default::default();
        let mut made: Vec<(String, &str, Option<String>)> = Vec::new();
        for (n, (concept, asks, cut)) in steps.into_iter().enumerate() {
            let target = made.get(n / 2).map(|(id, ..)| id.clone());
            let id = from.append(&[draft(NAMES[concept], n as i64, target.as_deref())]).unwrap().remove(0);
            made.push((id, NAMES[concept], target));
            if cut {
                from.cut(NAMES[concept]).unwrap();
            }
            from.push(&remote).unwrap();
            let interest = asks.map(|(some, at)| {
                let named = NAMES.iter().enumerate().filter(|(i, _)| some & (1 << i) != 0).map(|(_, name)| *name);
                Interest::new(named, at.and_then(|at| made.get(at)).map(|(id, ..)| id.as_str()))
            });
            for ((source, engine), place) in sources.iter().zip(&engines).zip(&mut places) {
                let log = log(engine, interest.clone());
                let pulled = log.pull(*source, place.as_ref()).unwrap();
                *place = Place::from_json(&pulled.place.to_json());
                prop_assert_eq!(place.as_ref(), Some(&pulled.place));
                let held = held(&log);
                for (id, concept, target) in &made {
                    let wanted = interest.as_ref().is_none_or(|i| {
                        i.concepts.contains(*concept) || target.as_ref().is_some_and(|t| i.targets.contains(t))
                    });
                    prop_assert!(!wanted || held.contains(id));
                }
            }
        }
    }
}

#[test]
fn the_rest_is_left_and_a_tile_that_was_not_wanted_is_read_once() {
    let (from, remote) = (log(&Shared::default(), None), MemoryRemote::default());
    for (n, name) in NAMES.iter().enumerate() {
        from.append(&[draft(name, n as i64, None)]).unwrap();
    }
    from.push(&remote).unwrap();
    let listed = Listed(&remote, Cell::default());
    let engine = Shared::default();
    for _ in 0..2 {
        let some = log(&engine, concepts(&["a@1"]));
        some.pull(&listed, None).unwrap();
        assert_eq!((held(&some).len(), listed.1.get()), (1, 3));
    }
    // A log can tell what is in its tiles, so it names only what is wanted.
    let asked = Interest::new(["b@1"], []);
    assert_eq!(from.served().since(None, Some(&asked)).unwrap().names.len(), 1);
}

#[test]
fn a_place_is_good_for_a_narrower_interest_and_not_for_a_wider_one() {
    let from = log(&Shared::default(), None);
    from.append(&[draft("a@1", 1, None), draft("b@1", 2, None), draft("c@1", 3, None)]).unwrap();
    let engine = Shared::default();
    let place = log(&engine, concepts(&["a@1", "b@1"])).pull(&from.served(), None).unwrap().place;
    let narrow = log(&engine, concepts(&["b@1"])).pull(&from.served(), Some(&place)).unwrap();
    assert_eq!((narrow.taken, &narrow.place.of), (0, &place.of));
    assert_eq!(log(&engine, None).pull(&from.served(), Some(&narrow.place)).unwrap().taken, 1);
}

#[test]
fn a_source_says_what_it_cannot_answer_for_and_an_erasure_reaches_everyone() {
    let ana = log(&Shared::default(), None);
    let ids = ana.append(&[draft("a@1", 1, None)]).unwrap();
    let bina = log(&Shared::default(), concepts(&["a@1"]));
    let first = bina.pull(&ana.served(), None).unwrap();
    assert_eq!(first.lacks, Some(Lack::Nothing));
    ana.redact(&ids, 2).unwrap();
    bina.pull(&ana.served(), Some(&first.place)).unwrap();
    let row = bina.scan(&Scan { ids: Some(ids), ..Scan::default() }).unwrap().remove(0);
    assert!(matches!(row.content, Content::Redacted(_)));

    let more = log(&Shared::default(), concepts(&["a@1", "b@1"]));
    assert_eq!(more.pull(&bina.served(), None).unwrap().lacks, Some(Lack::These(Interest::new(["b@1"], []))));
    assert_eq!(log(&Shared::default(), None).pull(&bina.served(), None).unwrap().lacks, Some(Lack::TheRest));
    assert_eq!(more.pull(&MemoryRemote::default(), None).unwrap().lacks, None);
}

#[test]
fn an_interest_has_the_json_of_the_other_language() {
    let some = Interest::new(["b@1", "a@1"], []);
    assert_eq!(some.to_json(), json!({ "concepts": ["a@1", "b@1"] }));
    assert_eq!(Interest::from_json(&some.to_json()), Some(some.clone()));
    assert_eq!(Interest::from_json(&json!({ "entities": ["e"] })), None);
    let other = Interest::new(["c@1"], ["x"]);
    let both = some.joined(&other);
    assert!(covers(Some(&both), Some(&some)) && covers(Some(&both), Some(&other)) && covers(None, Some(&both)));
    assert!(!covers(Some(&some), Some(&other)) && !covers(Some(&other), Some(&some)) && !covers(Some(&both), None));
}
