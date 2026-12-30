//! Prints `../../packages/penlog/vectors/disk.json`: a store's entries as the encrypted layer leaves them, for every language that
//! reads one. Run it only when that layout changes:
//!
//!     cargo run --example make_disk_vectors > ../../packages/penlog/vectors/disk.json

use std::sync::Arc;

use cosys_penlog::{Encrypted, Engine, Key, MemoryEngine};
use serde_json::json;

fn main() {
    let hex = |bytes: &[u8]| bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
    let key = Key::from_bytes([9; 32]);
    let under = Arc::new(MemoryEngine::default());
    let store = Encrypted::open(under.clone(), &key).expect("a new store opens");
    let mut entries = Vec::new();
    let mut before = under.range("").expect("memory can be read");
    let proof = before[0].clone();
    for (name, value) in [("t/a", vec![0, 255]), ("x/a", vec![]), ("l/a/about/b%2Fc", vec![]), ("n/1", vec![7; 300])] {
        store.write(&[(name.into(), value.clone())]).expect("memory can be written");
        let now = under.range("").expect("memory can be read");
        let (hidden, sealed) = now.iter().find(|entry| !before.contains(entry)).expect("one entry is new");
        entries.push(json!({ "key": name, "value": hex(&value), "name": hidden, "sealed": hex(sealed) }));
        before = now;
    }
    let all = json!({ "storeKey": hex(key.as_bytes()), "proof": hex(&proof.1), "entries": entries });
    println!("{}", serde_json::to_string_pretty(&all).expect("this is JSON"));
}
