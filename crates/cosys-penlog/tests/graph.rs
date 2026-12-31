//! The graph a log gives, and rules in Ascent over it, against each other.

use std::collections::BTreeSet;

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
fn log(who: u8) -> Log {
    let signer = MemorySigner::from_secret([who; 32]);
    let parts = Parts {
        engine: Box::new(MemoryEngine::default()),
        vault: Box::new(MemoryVault::default()),
        door: Box::new(Any),
        signer: Some(Box::new(signer)),
        interest: None,
    };
    Log::open(parts).unwrap()
}

ascent::ascent! {
    struct Reach;
    relation start(String);
    relation link(String, String, String);
    relation reached(String);
    reached(to) <-- start(from), link(from, _, to);
    reached(to) <-- reached(from), link(from, _, to);
}
fn by_rules(graph: &Graph, id: &str) -> BTreeSet<String> {
    let mut rules = Reach { start: vec![(id.to_owned(),)], link: graph.links.clone(), ..Reach::default() };
    rules.run();
    rules.reached.into_iter().map(|(id,)| id).collect()
}

#[test]
fn a_redaction_or_a_closed_record_breaks_no_line() {
    let (ana, remote) = (log(1), MemoryRemote::default());
    let mut ids: Vec<String> = Vec::new();
    for n in 0..4 {
        let refs = ids.last().map(|id| (MADE_FROM, id.as_str()).into()).into_iter().collect();
        let draft = Draft { concept: "step@1".into(), stamp: n, entity: "e".into(), refs, body: json!({ "n": n }) };
        ids.extend(ana.append(&[draft]).unwrap());
    }
    let graph = Graph::of(&ana).unwrap();
    assert_eq!(graph.kinds.len(), 4);
    let why: BTreeSet<&str> = ids[..3].iter().map(String::as_str).collect();
    assert_eq!(graph.reach(&[&ids[3]], Way::Out, Some(&[MADE_FROM])), why);
    assert!(graph.reach(&[&ids[3]], Way::Out, Some(&["about"])).is_empty());
    assert_eq!(graph.lineage(&[&ids[1]], Way::In, None).len(), 2);

    // It takes along the two made from it.
    ana.redact(&ids[1..2], 9).unwrap();
    assert_eq!(Graph::of(&ana).unwrap(), graph);
    // Bina holds none of the keys.
    ana.push(&remote).unwrap();
    let bina = log(2);
    bina.pull(&remote, None).unwrap();
    assert_eq!(Graph::of(&bina).unwrap(), graph);
}

#[test]
fn a_graph_as_of_a_point_holds_what_had_come_by_then() {
    let ana = log(1);
    let step = |n: i64, on: Option<&String>| Draft {
        concept: "step@1".into(),
        stamp: n,
        entity: "e".into(),
        refs: on.map(|id| (MADE_FROM, id.as_str()).into()).into_iter().collect(),
        body: json!({ "n": n }),
    };
    let first = ana.append(&[step(0, None)]).unwrap().remove(0);
    let second = ana.append(&[step(1, Some(&first))]).unwrap().remove(0);
    let (then, point) = (Graph::of(&ana).unwrap(), ana.point().unwrap());
    // Its stamp says that it came first. The log's own order decides.
    let late = ana.append(&[step(-1, Some(&second))]).unwrap().remove(0);
    ana.redact(&[second.clone()], 9).unwrap();
    ana.cut("step@1").unwrap();
    let past = Graph::as_of(&ana.as_of(point.as_deref()).unwrap()).unwrap();
    assert_eq!(past, then);
    assert_eq!(past.reach(&[&first], Way::In, None), BTreeSet::from([second.as_str()]));
    let now = Graph::of(&ana).unwrap();
    assert_eq!(now.reach(&[&first], Way::In, None), BTreeSet::from([second.as_str(), late.as_str()]));
}

proptest! {
    #[test]
    fn ascent_reaches_what_a_walk_does(pairs in prop::collection::vec((0..12u8, 0..12u8), 0..30)) {
        let id = |n: u8| format!("r{n}");
        let links = pairs.iter().map(|&(a, b)| (id(a), "x".to_owned(), id(b))).collect();
        let graph = Graph { links, ..Graph::default() };
        for n in 0..12 {
            let walked: BTreeSet<String> = graph.reach(&[&id(n)], Way::Out, None).into_iter().map(str::to_owned).collect();
            prop_assert_eq!(by_rules(&graph, &id(n)), walked);
        }
    }
}
