//! What holds of any record made here.

use cosys_penlog::{
    check, move_key, open, seal, sign_commitment, Draft, Error, Key, KeyMove, Kind, MemorySigner, Record, Refusal, Relation,
    Signer, Tile, ATTEST, COMMITMENT, KEY_MOVE, SIGNATURE,
};
use proptest::prelude::*;
use serde_json::{json, Value};

fn json_value() -> impl Strategy<Value = Value> {
    let leaf = prop_oneof![
        Just(Value::Null),
        any::<bool>().prop_map(Value::from),
        any::<i32>().prop_map(Value::from),
        any::<f64>().prop_filter("JSON has no such number", |x| x.is_finite()).prop_map(Value::from),
        any::<String>().prop_map(Value::from),
    ];
    leaf.prop_recursive(3, 24, 4, |inner| {
        prop_oneof![
            prop::collection::vec(inner.clone(), 0..4).prop_map(Value::from),
            prop::collection::btree_map(any::<String>(), inner, 0..4).prop_map(|m| Value::Object(m.into_iter().collect())),
        ]
    })
}

fn draft() -> impl Strategy<Value = Draft> {
    let refs = prop::collection::vec(("[a-z]{1,4}", any::<String>()), 0..3)
        .prop_map(|xs| xs.into_iter().map(|(role, target)| Relation { role, target }).collect());
    (-(1i64 << 53) + 1..1 << 53, any::<String>(), refs, json_value())
        .prop_map(|(stamp, entity, refs, body)| Draft { concept: "note@1".into(), stamp, entity, refs, body })
}

fn as_doubles(v: &Value) -> String {
    cosys_penlog::canonical_json(v)
}

fn ana() -> MemorySigner {
    MemorySigner::from_secret([7; 32])
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 128, failure_persistence: None, ..ProptestConfig::default() })]

    #[test]
    fn a_sealed_record_opens_to_its_draft_and_travels(draft in draft()) {
        let key = Key::random().unwrap();
        let record = seal(&draft, &ana(), &key).unwrap();
        prop_assert_eq!(check(&record), Ok(Kind::Sealed));
        let opened = open(&record, &key).unwrap();
        prop_assert_eq!(&opened.entity, &draft.entity);
        prop_assert_eq!(as_doubles(&opened.body), as_doubles(&draft.body));
        prop_assert_eq!(open(&record, &Key::random().unwrap()), Err(Error::WrongKey));
        let sent = Record::from_json(&serde_json::from_str(&record.to_json().to_string()).unwrap()).unwrap();
        prop_assert_eq!(&sent, &record);
        let tile = Tile::pack(vec![record]).unwrap();
        prop_assert_eq!(Tile::read(&tile.bytes).unwrap(), tile);
    }

    #[test]
    fn any_bytes_are_a_tile_or_an_error(bytes in prop::collection::vec(any::<u8>(), 0..200)) {
        let _ = Tile::read(&bytes);
    }

    #[test]
    fn one_changed_byte_of_a_tile_never_gives_another_record_that_holds(at in any::<prop::sample::Index>(), to in any::<u8>()) {
        let draft = Draft { concept: "note@1".into(), stamp: 1, entity: "e".into(), refs: vec![], body: json!({ "n": 1 }) };
        let record = seal(&draft, &ana(), &Key::from_bytes([3; 32])).unwrap();
        let tile = Tile::pack(vec![record.clone()]).unwrap();
        let mut bytes = tile.bytes.clone();
        let at = at.index(bytes.len());
        bytes[at] = to;
        if let Ok(other) = Tile::read(&bytes) {
            for r in other.records {
                prop_assert!(check(&r).is_err() || r == record);
            }
        }
    }
}

#[test]
fn what_is_stored_shows_neither_entity_nor_body_nor_their_length() {
    let of = |entity: &str, text: &str| {
        let draft = Draft { concept: "note@1".into(), stamp: 1, entity: entity.into(), refs: vec![], body: json!({ "text": text }) };
        seal(&draft, &ana(), &Key::random().unwrap()).unwrap()
    };
    let (a, b) = (of("thing:secret", "Dhulikhel"), of("thing:other", "Patan"));
    for hidden in ["secret", "Dhulikhel"] {
        assert!(!a.to_json().to_string().contains(hidden));
    }
    assert_eq!(a.to_json().to_string().len(), b.to_json().to_string().len());
    assert_ne!(a.id, of("thing:secret", "Dhulikhel").id);
}

#[test]
fn a_move_and_a_commitment_are_signed() {
    let step = KeyMove { record: "r".into(), under: "r".into(), to: None };
    let redaction = move_key(&step, 2, &ana()).unwrap();
    assert_eq!(check(&redaction), Ok(Kind::Move(step)));
    let mut forged = redaction.clone();
    forged.body["to"] = "bina".into();
    assert_eq!(check(&forged), Err(Refusal::IdIsNotTheHash));

    let draft = |concept: &str| Draft { concept: concept.into(), stamp: 1, entity: "close:x".into(), refs: vec![], body: json!({ "kind": "close" }) };
    let (open, signature) = sign_commitment(&draft(COMMITMENT), &ana()).unwrap();
    assert_eq!(check(&open), Ok(Kind::Open));
    assert_eq!(check(&signature), Ok(Kind::Signature { signs: open.id }));
    assert_eq!(sign_commitment(&draft("note@1"), &ana()).unwrap_err(), Error::ConceptIsSealed);
}

#[test]
fn a_body_that_is_no_object_is_refused_and_not_a_crash() {
    for concept in ["note@1", KEY_MOVE, SIGNATURE, COMMITMENT, ATTEST] {
        for body in [json!(null), json!("x"), json!(1), json!([]), json!({})] {
            let author = check(&seal_one()).map(|_| seal_one().author).unwrap();
            let refs = vec![Relation { role: "signs".into(), target: "y".into() }];
            let record = Record { id: "x".into(), concept: concept.into(), author, stamp: 1, entity: String::new(), refs, body };
            assert!(check(&record).is_err());
        }
    }
}

fn seal_one() -> Record {
    let draft = Draft { concept: "note@1".into(), stamp: 1, entity: "e".into(), refs: vec![], body: json!(1) };
    seal(&draft, &ana(), &Key::from_bytes([1; 32])).unwrap()
}

#[test]
fn a_faulty_signer_is_found_out_and_reserved_names_are_refused() {
    struct Faulty(MemorySigner);
    impl Signer for Faulty {
        fn author(&self) -> [u8; 32] {
            self.0.author()
        }
        fn sign(&self, message: &[u8]) -> Option<[u8; 64]> {
            self.0.sign(message).map(|mut s| {
                s[0] ^= 1;
                s
            })
        }
    }
    let key = Key::from_bytes([1; 32]);
    let mut draft = Draft { concept: "note@1".into(), stamp: 1, entity: "e".into(), refs: vec![], body: json!(1) };
    assert_eq!(seal(&draft, &Faulty(ana()), &key), Err(Error::Refused(Refusal::AuthorDidNotSign)));
    draft.stamp = 1 << 53;
    assert_eq!(seal(&draft, &ana(), &key), Err(Error::Refused(Refusal::StampOutOfRange)));
    draft.stamp = 1;
    for name in ["@sealed", "@redacted", "@moved", "@invalid"] {
        draft.body = json!({ name: 1 });
        assert_eq!(seal(&draft, &ana(), &key), Err(Error::ReservedName));
    }
    draft.concept = COMMITMENT.into();
    assert_eq!(seal(&draft, &ana(), &key), Err(Error::ConceptIsNotSealed));
    assert_eq!(format!("{key:?}"), "Key(..)");
}
