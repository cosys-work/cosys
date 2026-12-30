//! TypeQL over a log: what it answers, what it refuses, and that a settled answer is never taken back.
#![cfg(feature = "typeql")]

use std::collections::BTreeSet;

use cosys_penlog::*;
use proptest::prelude::*;
use serde_json::{json, Value as Json};

fn record(id: &str, concept: &str, refs: &[(&str, &str)], body: Json) -> Record {
    let refs: Vec<Json> = refs.iter().map(|(role, target)| json!({ "role": role, "target": target })).collect();
    Record::from_json(&json!({ "id": id, "concept": concept, "author": "ana", "stamp": 1, "entity": id, "refs": refs, "body": body })).unwrap()
}
fn facts(records: &[Record]) -> Facts {
    let mut facts = Facts::new(Types::default().sub("invoice", "document").sub("letter", "document"));
    records.iter().for_each(|x| facts.add(x, true));
    facts
}
/// The rows as text, one variable after another.
fn rows(facts: &Facts, question: &str) -> Vec<String> {
    let answer = facts.ask(question, &[]).unwrap_or_else(|e| panic!("{question}: {e}"));
    let text = |x: &Term| match x {
        Term::Record(id) => id.clone(),
        Term::Kind(kind) => kind.clone(),
        Term::Field(_, x) | Term::Value(x) => x.to_json().to_string().trim_matches('"').to_owned(),
    };
    answer.rows.iter().map(|row| row.iter().map(text).collect::<Vec<_>>().join(" ")).collect()
}
fn some() -> Facts {
    facts(&[
        record("i1", "invoice@1", &[("to", "p1"), ("from", "p2")], json!({ "total": 10, "tags": ["a", "b"], "note": null })),
        record("i2", "invoice@2", &[("to", "p1"), ("from", "p1")], json!({ "total": 2.5, "tags": ["b"], "paid": true })),
        record("l1", "letter@1", &[("to", "p2"), ("about", "i1"), ("copy", "p2")], json!({ "text": "Late \"again\"" })),
        record("p1", "person@1", &[], json!({ "name": "Ana", "age": 30, "home": { "city": "Pokhara" } })),
        record("p2", "person@1", &[], json!({ "name": "Bina", "age": 30.0 })),
    ])
}

#[test]
fn it_answers() {
    let f = some();
    for (question, answer) in [
        ("match $x isa person;", vec!["p1", "p2"]),
        ("match $x isa document;", vec!["i1", "i2", "l1"]),
        ("match $x isa! document;", vec![]),
        ("match $x isa! $t; $t sub document; select $t; distinct;", vec!["invoice", "letter"]),
        ("match $x isa! $t; $t label letter; select $x;", vec!["l1"]),
        ("match $x has name \"Ana\";", vec!["p1"]),
        ("match $x has pen_id \"i2\";", vec!["i2"]),
        ("match $x has pen_concept \"invoice@2\";", vec!["i2"]),
        ("match $x has pen_entity $e, isa letter; select $e;", vec!["l1"]),
        ("match $x has total $n; $n > 5; select $n;", vec!["10"]),
        ("match $x has total $n; $n != 10; select $n;", vec!["2.5"]),
        ("match $x has total <= 2.5;", vec!["i2"]),
        ("match $x has paid true;", vec!["i2"]),
        ("match $x has text contains \"\\\"again\\\"\";", vec!["l1"]),
        // A list gives each value, and one variable twice is one value.
        ("match $x has tags $t; $y has tags $t; not { $x is $y; }; select $t;", vec!["b", "b"]),
        ("match $x has age $n; $y has age $n; $x has name \"Ana\"; $y has name $m; select $m;", vec!["Ana", "Bina"]),
        // An object and a null are not values.
        ("match $x has $v, isa person; select $v;", vec!["30", "30", "Ana", "Bina"]),
        ("match $x links (to: $p); $p has name \"Ana\"; select $x;", vec!["i1", "i2"]),
        ("match invoice (to: $a, from: $b);", vec!["p1 p1", "p1 p2"]),
        // Two players of one statement are two links.
        ("match $x isa invoice, links ($a, $b); $a is $b; select $x;", vec!["i2"]),
        ("match $x isa letter, links (to: $a), links ($b); select $a, $b;", vec!["p2 i1", "p2 p2"]),
        ("match $x isa letter, links (to: $a, $b); select $b;", vec!["i1", "p2"]),
        ("match $p isa person; { $x links (from: $p); } or { $x links (copy: $p); }; select $x, $p;", vec!["i1 p2", "i2 p1", "l1 p2"]),
        ("match $p isa person; not { $x links (from: $p); $x links (to: $p); };", vec!["p2"]),
        ("match $x isa invoice; select $x; match $x links (from: $p); select $p;", vec!["p1", "p2"]),
        ("match $x has total $n; reduce $sum = sum($n), $all = count, $least = min($n), $most = max($n), $mean = mean($n);", vec!["12.5 2 2.5 10 6.25"]),
        ("match $x links (to: $p); reduce $n = count groupby $p; sort $n desc;", vec!["p1 2", "p2 1"]),
        ("match $x isa robot; reduce $n = count;", vec!["0"]),
        ("match $x isa robot, has size $s; reduce $n = max($s);", vec![]),
        ("match $x has total $n; select $n; sort $n desc; limit 1;", vec!["10"]),
        ("match $x isa document; offset 1; limit 1;", vec!["i2"]),
    ] {
        assert_eq!(rows(&f, question), answer, "{question}");
    }
}

#[test]
fn functions_call_themselves() {
    let chain: Vec<Record> = (0..50).map(|n| record(&format!("s{n:02}"), "step@1", &[("after", &format!("s{:02}", (n + 1) % 50))], json!({ "n": n }))).collect();
    let f = facts(&chain);
    let reach = r#"with fun reached($r: step) -> { step }:
        match { $r links (after: $t); } or { let $m in reached($r); $m links (after: $t); };
        return { $t };"#;
    assert_eq!(rows(&f, &format!("{reach} match $s has n 3; let $t in reached($s); select $t;")).len(), 50);
    // The other way round, each step asks of the next.
    let turned = "with fun reached($r: step) -> { step }: match $r links (after: $m); { $t is $m; } or { let $t in reached($m); }; return { $t };";
    assert_eq!(rows(&f, &format!("{turned} match $s has n 3; let $t in reached($s); select $t;")).len(), 50);

    let two = "with fun even($r: step) -> { step }: match { $t is $r; } or { let $m in odd($r); $m links (after: $t); }; return { $t };
        with fun odd($r: step) -> { step }: match let $m in even($r); $m links (after: $t); return { $t };";
    assert_eq!(rows(&f, &format!("{two} match $s has n 0; let $t in even($s); select $t;")).len(), 25);
    // What cannot be reached is known only once all that can be is.
    let not = format!("{two} with fun rest($r: step) -> {{ step }}: match $t isa step; not {{ let $t in even($r); }}; return {{ $t }};");
    assert_eq!(rows(&f, &format!("{not} match $s has n 0; let $t in rest($s); $t has n $n; $n < 6; select $n;")), ["1", "3", "5"]);
    assert!(!f.ask(&format!("{not} match $s has n 0; let $t in rest($s);"), &[]).unwrap().settled);
    let own = "with fun odd($r: step) -> { step }: match $t isa step; not { let $t in odd($r); }; return { $t };";
    assert!(matches!(f.ask(&format!("{own} match $s has n 0; let $t in odd($s);"), &[]), Err(TypeqlError::Wrong(_))));
}

#[test]
fn it_says_what_kind_of_answer_it_is() {
    let f = some();
    let settled = |q: &str| f.ask(q, &[]).unwrap().settled;
    assert!(settled("match $x isa person; { $x has age 30; } or { $x has name \"Ana\"; }; select $x; distinct;"));
    assert!(!settled("match $x isa person; not { $x has age 30; };"));
    assert!(!settled("match $x isa person; reduce $n = count;"));
    assert!(!settled("match $x isa person; limit 1;"));
    let odd = f.ask("match $x isa persn, has nmae $n, links (tto: $y);", &[]).unwrap();
    assert_eq!((odd.rows.len(), odd.unseen), (0, vec!["nmae".to_owned(), "persn".to_owned(), "tto".to_owned()]));
}

#[test]
fn values_are_given_beside_the_text() {
    let f = some();
    let ask = |name: &str| f.ask("given $n: string; match $x has name == $n; select $x;", &[("n", name.into())]).unwrap().rows;
    assert_eq!(ask("Ana"), [[Term::Record("p1".into())]]);
    assert!(ask("\"; match $x isa person;").is_empty());
    for (question, given) in [
        ("given $n: string; match $x has name == $n;", vec![]),
        ("given $n: string; match $x has name == $n;", vec![("n", Value::from(1))]),
        ("match $x has name \"Ana\";", vec![("n", Value::from(1))]),
    ] {
        assert!(matches!(f.ask(question, &given), Err(TypeqlError::Wrong(_))), "{question}");
    }
}

#[test]
fn it_refuses_the_rest() {
    let f = some();
    for question in [
        "insert $x isa person;",
        "match $x isa person; delete $x;",
        "match $x isa person; insert $y isa person;",
        "define entity person;",
        "match $x isa person; try { $x has age $a; };",
        "match $x isa person; fetch { \"a\": $x.age };",
        "match $x has text like \".*\";",
        "match $x isa person; let $n = 1 + 1;",
        "match $x has total $n; $n + 1 > 3;",
        "match $x iid 0x1;",
        "match entity $t;",
        "match $x has total $n; reduce $m = median($n);",
    ] {
        assert!(matches!(f.ask(question, &[]), Err(TypeqlError::NotHere(_))), "{question}: {:?}", f.ask(question, &[]));
    }
    for question in [
        "match $x isa person; $n > 3;",
        "match $x isa person; select $y;",
        "match $x isa person; $x has $x;",
        "match { $x has name $n; } or { $x has age $a; }; $n == \"Ana\";",
        "match let $x in nothing();",
        "match $x isa person; not { $n > 3; };",
    ] {
        assert!(matches!(f.ask(question, &[]), Err(TypeqlError::Wrong(_))), "{question}: {:?}", f.ask(question, &[]));
    }
    assert!(matches!(f.ask("match $x isa", &[]), Err(TypeqlError::Syntax(_))));
}

#[test]
fn it_answers_another_program_as_the_vectors_say() {
    let all: Json = serde_json::from_str(include_str!("../../../packages/penlog/vectors/typeql-answers.json")).unwrap();
    let mut f = Facts::new(Types::default());
    all["records"].as_array().unwrap().iter().for_each(|x| f.add(&Record::from_json(x).unwrap(), true));
    for case in all["cases"].as_array().unwrap() {
        assert_eq!(f.answer(case["question"].as_str().unwrap(), &case["given"]), case["answer"], "{}", case["question"]);
    }
    for given in [json!([]), json!({ "n": [1] }), json!({ "n": null })] {
        assert!(f.answer("given $n: string; match $x has name == $n;", &given)["refused"].is_string(), "{given}");
    }
}

struct Any;
impl Door for Any {
    fn may_write(&self, _: &Record) -> Verdict {
        Verdict::Yes
    }
    fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
        Ok(content)
    }
}

#[test]
fn a_redacted_record_is_named_and_keeps_its_place() {
    let log = Log::open(Parts {
        engine: Box::new(MemoryEngine::default()),
        vault: Box::new(MemoryVault::default()),
        door: Box::new(Any),
        signer: Some(Box::new(MemorySigner::from_secret([1; 32]))),
        interest: None,
    })
    .unwrap();
    let write = |concept: &str, refs: Vec<Relation>, body: Json| {
        log.append(&[Draft { concept: concept.into(), stamp: 1, entity: "e".into(), refs, body }]).unwrap().remove(0)
    };
    let ana = write("person@1", vec![], json!({ "name": "Ana" }));
    let note = write("note@1", vec![("about", ana.as_str()).into()], json!({ "text": "hi" }));
    log.redact(std::slice::from_ref(&ana), 2).unwrap();
    let f = Facts::of(&log, Types::default()).unwrap();
    let ask = |q: &str| f.ask(q, &[]).unwrap();

    let line = ask("match $n isa note, links (about: $p); $p isa person;");
    assert_eq!((line.rows, line.without), (vec![vec![Term::Record(note), Term::Record(ana.clone())]], vec![]));
    let read = ask("match $p isa person, has name $n;");
    assert_eq!((read.rows.len(), read.without), (0, vec![ana.clone()]));
    // Nothing of a note is closed, and what is not said to be a note could be anyone.
    assert!(ask("match $n isa note, has text $t;").without.is_empty());
    assert_eq!(ask("match $n has text $t;").without, vec![ana.clone()]);
    assert!(ask("match $p isa person, has pen_stamp $s;").without.is_empty());
    // The log's own records are not the app's.
    assert_eq!(ask("match $x isa! $t; select $t; distinct;").rows.len(), 2);
}

/// Questions over records of kinds `a` and `b`, with links in roles `r` and `s` and numbers `n` and `m`.
fn patterns(depth: u32) -> BoxedStrategy<String> {
    let v = || prop::sample::select(vec!["$x", "$y", "$z"]);
    let one = prop_oneof![
        (v(), prop::sample::select(vec!["a", "b", "ab"])).prop_map(|(x, k)| format!("{x} isa {k};")),
        (v(), prop::sample::select(vec!["n", "m"]), 0..3u8).prop_map(|(x, f, n)| format!("{x} has {f} {n};")),
        (v(), v(), prop::sample::select(vec!["n", "m"])).prop_map(|(x, y, f)| format!("{x} has {f} $v; {y} has {f} $v;")),
        (v(), v(), prop::sample::select(vec!["r", "s"])).prop_map(|(x, y, r)| format!("{x} links ({r}: {y});")),
        (v(), v(), v()).prop_map(|(x, y, z)| format!("{x} links ({y}, {z});")),
    ];
    if depth == 0 {
        return prop::collection::vec(one, 1..4).prop_map(|x| x.join(" ")).boxed();
    }
    let less = move || patterns(depth - 1);
    prop_oneof![less(), (less(), less(), less()).prop_map(|(a, b, c)| format!("{a} {{ {b} }} or {{ {c} }};"))].boxed()
}
fn records() -> impl Strategy<Value = Vec<Record>> {
    let one = (any::<bool>(), prop::collection::vec((any::<bool>(), 0..8usize), 0..3), prop::option::of(0..3u8), prop::option::of(0..3u8));
    prop::collection::vec(one, 1..8).prop_map(|all| {
        let each = all.into_iter().enumerate().map(|(i, (kind, links, n, m))| {
            let ids: Vec<(&str, String)> = links.into_iter().map(|(r, to)| (if r { "r" } else { "s" }, format!("t{to}"))).collect();
            let refs: Vec<(&str, &str)> = ids.iter().map(|(r, to)| (*r, to.as_str())).collect();
            record(&format!("t{i}"), if kind { "a@1" } else { "b@1" }, &refs, json!({ "n": n, "m": m }))
        });
        each.collect()
    })
}
fn read(records: &[Record], question: &str) -> Result<Answer, TypeqlError> {
    let mut facts = Facts::new(Types::default().sub("a", "ab").sub("b", "ab"));
    records.iter().for_each(|x| facts.add(x, true));
    facts.ask(question, &[])
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(600))]

    #[test]
    fn a_settled_answer_only_grows_in_any_order(all in records(), some in 0..8usize, question in patterns(2)) {
        let question = format!("match {question}");
        if let Ok(whole) = read(&all, &question) {
            prop_assert!(whole.settled);
            let mut turned = all.clone();
            turned.reverse();
            prop_assert_eq!(&read(&turned, &question).unwrap(), &whole);
            let part = read(&all[..some.min(all.len())], &question).unwrap();
            let whole: BTreeSet<_> = whole.rows.into_iter().collect();
            prop_assert!(part.rows.iter().all(|x| whole.contains(x)), "{}", question);
        }
    }

    /// However a function goes about it, what it reaches is what a walk along the links does.
    #[test]
    fn a_function_reaches_what_a_walk_does(pairs in prop::collection::vec((0..9usize, 0..9usize), 0..20)) {
        let name = |n: usize| format!("t{n}");
        let all: Vec<Record> = (0..9).map(|n| {
            let to: Vec<String> = pairs.iter().filter(|x| x.0 == n).map(|x| name(x.1)).collect();
            record(&name(n), "a@1", &to.iter().map(|x| ("r", x.as_str())).collect::<Vec<_>>(), json!({}))
        }).collect();
        let links = pairs.iter().map(|&(a, b)| (name(a), "r".to_owned(), name(b))).collect();
        let graph = Graph { links, ..Graph::default() };
        for f in [
            "with fun f($r: a) -> { a }: match { $r links (r: $t); } or { let $m in f($r); $m links (r: $t); }; return { $t };",
            "with fun f($r: a) -> { a }: match $r links (r: $m); { $t is $m; } or { let $t in f($m); }; return { $t };",
            "with fun f($r: a) -> { a }: match { $r links (r: $t); } or { let $m in f($r); let $t in f($m); }; return { $t };",
            "with fun f($r: a) -> { a }: match { $r links (r: $t); } or { let $t in g($r); }; return { $t };
             with fun g($r: a) -> { a }: match let $m in f($r); select $m; match $m links (r: $t); return { $t };",
        ] {
            let found = read(&all, &format!("{f} match $s has pen_id \"t0\"; let $t in f($s); select $t;")).unwrap();
            let found: BTreeSet<String> = found.rows.iter().map(|x| if let Term::Record(id) = &x[0] { id.clone() } else { panic!() }).collect();
            let walked: BTreeSet<String> = graph.reach(&["t0"], Way::Out, None).into_iter().map(str::to_owned).collect();
            prop_assert_eq!(found, walked, "{}", f);
        }
    }

    /// The order of the steps is the plan's to choose, so writing them another way round changes nothing.
    #[test]
    fn the_order_it_is_written_in_does_not_matter(all in records(), a in patterns(1), b in patterns(1)) {
        let one = read(&all, &format!("match $x isa ab; $y isa ab; $z isa ab; {a} {b} select $x, $y, $z;"));
        let other = read(&all, &format!("match {b} {a} $z isa ab; $y isa ab; $x isa ab; select $x, $y, $z;"));
        prop_assert_eq!(one, other);
    }
}

#[test]
fn nothing_tells_of_what_a_reader_may_not_read() {
    let log = Log::open(Parts {
        engine: Box::new(MemoryEngine::default()),
        vault: Box::new(MemoryVault::default()),
        door: Box::new(Any),
        signer: Some(Box::new(MemorySigner::from_secret([1; 32]))),
        interest: None,
    })
    .unwrap();
    let write = |entity: &str, concept: &str, refs: Vec<Relation>, body: Json| {
        log.append(&[Draft { concept: concept.into(), stamp: 1, entity: entity.into(), refs, body }]).unwrap().remove(0)
    };
    let hers = write("asha", "person@1", vec![], json!({ "name": "Asha" }));
    let his = write("bir", "person@1", vec![], json!({ "name": "Bir", "secret": 7 }));
    let gone = write("bir", "person@1", vec![], json!({ "name": "Gone" }));
    let note = write("asha", "note@1", vec![("about", his.as_str()).into()], json!({ "text": "hi" }));
    log.redact(std::slice::from_ref(&gone), 2).unwrap();
    let all = Facts::of(&log, Types::default()).unwrap();
    let f = Facts::seen_by(&log, Types::default(), |r| r.entity == "asha").unwrap();
    let ids = |f: &Facts, q: &str| f.ask(q, &[]).unwrap().rows.concat();

    assert_eq!(ids(&all, "match $p isa person;").len(), 3);
    assert_eq!(ids(&f, "match $p isa person;"), [Term::Record(hers)]);
    let names = f.ask("match $p has name $n; select $n;", &[]).unwrap();
    assert_eq!((names.rows.len(), names.without), (1, vec![]));
    // A name that only a hidden record has is as unknown as one that nothing has.
    assert_eq!(f.ask("match $p has secret $s;", &[]).unwrap().unseen, ["secret"]);
    assert!(all.ask("match $p has secret $s;", &[]).unwrap().unseen.is_empty());
    // Her note names his record, so its id shows, and nothing else of it does.
    assert_eq!(ids(&f, "match $n isa note, links (about: $p); select $p;"), [Term::Record(his.clone())]);
    assert!(ids(&f, "match $n isa note, links (about: $p); $p has name $x;").is_empty());
    assert!(ids(&f, "match $n isa note, links (about: $p); $p isa person;").is_empty());
    assert_eq!(ids(&f, "match $n isa note; not { $n links (about: $p); $p isa person; };"), [Term::Record(note)]);
}
