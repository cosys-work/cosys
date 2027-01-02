//! Worths along links and readings of provenance, held to the same file as `@cosys/penlog`.

use std::collections::BTreeMap;

use cosys_penlog::semiring::{paths, read_as, Derivation, Levels, Link, Reached, Route, Semiring, Sets, Shortest, Shown, Total, Widest};
use cosys_penlog::{canonical_json, Graph, Way};
use proptest::prelude::*;
use serde_json::{json, Value};

fn number(x: f64) -> Value {
    if x.is_finite() {
        json!(x)
    } else {
        json!(if x > 0.0 { "Infinity" } else { "-Infinity" })
    }
}

fn said<T>(found: Result<BTreeMap<String, T>, String>, as_json: impl Fn(T) -> Value) -> Value {
    match found {
        Ok(all) => all.into_iter().map(|(place, worth)| (place, as_json(worth))).collect(),
        Err(why) => json!({ "fails": why }),
    }
}

fn vectors() -> Value {
    serde_json::from_str(include_str!("../../../packages/penlog/vectors/semirings.json")).unwrap()
}

#[test]
fn paths_are_worth_what_the_shared_vectors_say() {
    for case in vectors()["walks"].as_array().unwrap() {
        let text = |x: &Value| x.as_str().unwrap().to_owned();
        let links: Vec<Link> = case["links"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| Link { record: text(&x["record"]), from: text(&x["from"]), to: text(&x["to"]), weight: x["weight"].as_f64().unwrap() })
            .collect();
        let most = case["most"].as_u64().map(|n| n as usize);
        let from = ["a"];
        let found = json!({
            "reached": said(paths(&links, &from, most, &Reached, |_| true), |x| json!(x)),
            "shortest": said(paths(&links, &from, most, &Shortest, |x| x.weight), number),
            "widest": said(paths(&links, &from, most, &Widest, |x| x.weight), number),
            "total": said(paths(&links, &from, most, &Total, |x| x.weight), number),
            "sets": said(paths(&links, &from, most, &Sets, |x| Sets::of(&x.record)), |x| json!(x)),
            "shown": said(paths(&links, &from, most, &Shown, Route::of), |x| x.map_or(Value::Null, |x| json!({ "length": x.length, "records": x.records }))),
        });
        assert_eq!(canonical_json(&found), canonical_json(&case["worths"]), "{case}");
    }
}

#[test]
fn provenance_reads_as_the_shared_vectors_say() {
    let vectors = vectors();
    let record = |id: &str| vectors["records"].as_array().unwrap().iter().find(|x| x["id"] == id).unwrap();
    let authors = ["ana", "bo", "cy"];
    let author = |id: &str| record(id)["author"].as_str().unwrap();
    for case in vectors["reads"].as_array().unwrap() {
        let ways: Vec<Derivation> = case["ways"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| Derivation {
                records: x["records"].as_array().unwrap().iter().map(|id| id.as_str().unwrap().to_owned()).collect(),
                times: x["times"].as_u64().unwrap(),
            })
            .collect();
        let found = json!({
            "ways": case["ways"],
            "counted": read_as(&ways, &Total, |_| 1.0).unwrap(),
            "sets": read_as(&ways, &Sets, Sets::of).unwrap(),
            "trusted": read_as(&ways, &Reached, |id| author(id) != "bo").unwrap(),
            "cost": number(read_as(&ways, &Shortest, |id| record(id)["stamp"].as_f64().unwrap() / 10.0).unwrap()),
            "level": read_as(&ways, &Levels, |id| authors.iter().position(|x| *x == author(id)).map(|x| x as u32)).unwrap(),
        });
        assert_eq!(canonical_json(&found), canonical_json(case));
    }
}

/// The laws of a commutative semiring, for three of its values.
fn laws<R: Semiring>(ring: &R, a: &R::Value, b: &R::Value, c: &R::Value) -> Result<(), String>
where
    R::Value: std::fmt::Debug,
{
    let (plus, times) = (|a: &R::Value, b: &R::Value| ring.plus(a, b), |a: &R::Value, b: &R::Value| ring.times(a, b));
    assert_eq!(&plus(&ring.zero(), a)?, a);
    assert_eq!(&times(&ring.one(), a)?, a);
    assert_eq!(times(&ring.zero(), a)?, ring.zero());
    assert_eq!(plus(a, b)?, plus(b, a)?);
    assert_eq!(times(a, b)?, times(b, a)?);
    assert_eq!(plus(&plus(a, b)?, c)?, plus(a, &plus(b, c)?)?);
    assert_eq!(times(&times(a, b)?, c)?, times(a, &times(b, c)?)?);
    assert_eq!(times(a, &plus(b, c)?)?, plus(&times(a, b)?, &times(a, c)?)?);
    Ok(())
}

fn sets() -> impl Strategy<Value = Vec<Vec<String>>> {
    let set = proptest::collection::btree_set("[a-d]", 0..3).prop_map(|x| x.into_iter().collect());
    // Least sets alone are values of it, and adding nothing makes them so.
    proptest::collection::vec(set, 0..3).prop_map(|x| Sets.plus(&x, &vec![]).unwrap())
}

proptest! {
    #[test]
    fn each_is_a_commutative_semiring(
        n in proptest::array::uniform3(0u8..9),
        l in proptest::array::uniform3(proptest::option::of(0u32..4)),
        s in proptest::array::uniform3(sets()),
    ) {
        let [a, b, c] = n.map(f64::from);
        laws(&Shortest, &a, &b, &c).unwrap();
        laws(&Widest, &a, &b, &c).unwrap();
        laws(&Total, &a, &b, &c).unwrap();
        laws(&Reached, &(a > 4.0), &(b > 4.0), &(c > 4.0)).unwrap();
        laws(&Levels, &l[0], &l[1], &l[2]).unwrap();
        laws(&Sets, &s[0], &s[1], &s[2]).unwrap();
    }
}

#[test]
fn a_graph_gives_its_links_to_be_weighed() {
    let link = |a: &str, role: &str, b: &str| (a.to_string(), role.to_string(), b.to_string());
    let graph = Graph { links: vec![link("a", "cites", "b"), link("b", "cites", "c"), link("a", "sees", "c")], ..Graph::default() };
    let far = |way, from| paths(&graph.along(way, Some(&["cites"])), &[from], None, &Shortest, |x| x.weight).unwrap();
    assert_eq!(far(Way::Out, "a")["c"], 2.0);
    assert_eq!(far(Way::In, "c")["a"], 2.0);
    let ways = paths(&graph.along(Way::Out, None), &["a"], None, &Total, |x| x.weight).unwrap();
    assert_eq!(ways["c"], 2.0);
}
