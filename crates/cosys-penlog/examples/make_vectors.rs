//! Prints `../../packages/penlog/vectors/rust.json`: records made here, for `@cosys/penlog` to judge. Run it only
//! when the signed form changes, since each run makes new keys and so new records:
//!
//!     cargo run --example make_vectors > ../../packages/penlog/vectors/rust.json

use cosys_penlog::{move_key, open, seal, sign_commitment, Draft, Key, KeyMove, MemorySigner, Record, Relation, COMMITMENT};
use serde_json::{json, Value};

fn main() {
    let ana = MemorySigner::from_secret([7; 32]);
    let draft = |concept: &str, stamp: i64, entity: &str, refs: Vec<Relation>, body: Value| Draft {
        concept: concept.into(),
        stamp,
        entity: entity.into(),
        refs,
        body,
    };
    let sealed = |draft: Draft| {
        let key = Key::random().expect("the system gives random bytes");
        let record = seal(&draft, &ana, &key).expect("the draft can be sealed");
        let opened = open(&record, &key).expect("what was sealed opens");
        let key: String = key.as_bytes().iter().map(|b| format!("{b:02x}")).collect();
        let opens = json!({ "entity": opened.entity, "body": opened.body });
        (record.clone(), json!({ "record": record.to_json(), "key": key, "opens": opens }))
    };
    let alone = |record: &Record| json!({ "record": record.to_json() });

    let (first, one) = sealed(draft("note@1", 1, "वस्तु:१", vec![], json!({ "text": "नमस्ते", "at": [1.5, 1e21, 2f64.powi(-24)] })));
    let refs = vec![Relation { role: "supersedes".into(), target: first.id.clone() }];
    let (_, two) = sealed(draft("note@1", -9007199254740991, "", refs, Value::Null));
    let step = KeyMove { record: first.id.clone(), under: first.id, to: None };
    let redaction = move_key(&step, 3, &ana).expect("a move can be signed");
    let (commitment, signature) =
        sign_commitment(&draft(COMMITMENT, 4, "close:x", vec![], json!({ "kind": "close" })), &ana).expect("a commitment can be signed");
    let all = [one, two, alone(&redaction), alone(&commitment), alone(&signature)];
    println!("{}", serde_json::to_string_pretty(&all).expect("records are JSON"));
}
