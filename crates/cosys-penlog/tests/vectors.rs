//! The records `@cosys/penlog` made, judged here as it judges them.

use cosys_penlog::{check, open, Key, Kind, Record, Tile, KEY_MOVE};
use ed25519_dalek::{Signature, VerifyingKey};
use serde_json::Value;

fn vectors() -> Value {
    serde_json::from_str(include_str!("../../../packages/penlog/vectors/signed.json")).expect("the vectors are JSON")
}
fn list<'a>(all: &'a Value, name: &str) -> &'a Vec<Value> {
    all[name].as_array().expect("a list of vectors")
}
fn record(vector: &Value) -> Record {
    Record::from_json(&vector["record"]).expect("a vector holds a record")
}
fn bytes(hex: &str) -> Vec<u8> {
    (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).expect("hex")).collect()
}
fn key(vector: &Value) -> Option<Key> {
    Some(Key::from_bytes(bytes(vector["key"].as_str()?).try_into().expect("a key is 32 bytes")))
}

#[test]
fn good_and_odd_records_are_taken_and_open_with_their_key() {
    let all = vectors();
    let (mut opened, mut moves) = (0, 0);
    for vector in list(&all, "good").iter().chain(list(&all, "odd")) {
        let record = record(vector);
        let kind = check(&record).unwrap_or_else(|why| panic!("{}: {why}", record.id));
        if let Kind::Move(step) = &kind {
            assert_eq!(record.concept, KEY_MOVE);
            assert_eq!(step.to.as_deref(), vector["record"]["body"]["to"].as_str());
            moves += 1;
        }
        if let Some(key) = key(vector) {
            let content = open(&record, &key).unwrap();
            assert_eq!(Value::from(content.entity), vector["opens"]["entity"]);
            assert_eq!(content.body, vector["opens"]["body"]);
            opened += 1;
        }
    }
    assert_eq!((opened, moves), (8, 2));
}

#[test]
fn text_is_written_as_javascript_writes_it() {
    let texts: Vec<Value> = serde_json::from_str(include_str!("../../../packages/penlog/vectors/text.json")).unwrap();
    assert!(texts.len() > 20);
    for pair in &texts {
        let value: Value = serde_json::from_str(pair["json"].as_str().unwrap()).unwrap();
        assert_eq!(Value::from(cosys_penlog::canonical_json(&value)), pair["canonical"]);
    }
}

#[test]
fn every_altered_record_is_refused() {
    let all = vectors();
    assert_eq!(list(&all, "refused").len(), 19);
    for vector in list(&all, "refused") {
        assert!(check(&record(vector)).is_err(), "{} was taken", vector["name"]);
    }
}

#[test]
fn the_librarys_own_check_would_have_refused_the_odd_ones() {
    let all = vectors();
    let strict = |vector: &Value| {
        let author: [u8; 32] = bytes(vector["record"]["author"].as_str().unwrap()).try_into().unwrap();
        let text = vector["record"]["body"]["signature"].as_str().unwrap();
        let signature = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, text).unwrap();
        let message = bytes(vector["message"].as_str().unwrap());
        VerifyingKey::from_bytes(&author)
            .and_then(|k| k.verify_strict(&message, &Signature::from_slice(&signature)?))
            .is_ok()
    };
    assert!(list(&all, "good").iter().filter(|v| v["message"].is_string()).all(strict));
    assert_eq!(list(&all, "odd").iter().filter(|v| strict(v)).count(), 0);
}

#[test]
fn the_tile_is_read_and_made_again_byte_for_byte() {
    let all = vectors();
    let theirs = bytes(all["tile"]["bytes"].as_str().unwrap());
    let tile = Tile::read(&theirs).unwrap();
    assert_eq!(Value::from(tile.id.clone()), all["tile"]["id"]);
    let mut ids: Vec<_> = tile.records.iter().map(|r| r.id.clone()).collect();
    ids.sort();
    assert_eq!(Value::from(ids), all["tile"]["records"]);
    for record in &tile.records {
        assert_eq!(check(record), Ok(Kind::Sealed));
    }
    let mut records = tile.records.clone();
    records.reverse();
    assert_eq!(Tile::pack(records).unwrap(), tile);
    for cut in [0, 1, 20, theirs.len() - 1] {
        assert!(Tile::read(&theirs[..cut]).is_err());
    }
    assert!(Tile::read(&[theirs.as_slice(), &[0]].concat()).is_err());
}
