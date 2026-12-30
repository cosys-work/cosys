//! What every engine and vault owes the log (`engineLaws` in `@cosys/penlog/testing`), run over each one,
//! and what their files show to someone who takes them.

use std::path::Path;
use std::sync::{Arc, Barrier};

use cosys_penlog::{Encrypted, Engine, EngineError, Entry, Key, Keys, MemoryEngine, MemoryVault, SqlEngine, SqlVault, Vault};
use proptest::prelude::*;
use rusqlite::Connection;
use tempfile::tempdir;

fn store_key() -> Key {
    Key::from_bytes([9; 32])
}

/// A schema of its own in the Postgres that `PENLOG_PG` names.
#[cfg(feature = "postgres")]
fn fresh_postgres() -> (cosys_penlog::PgEngine, postgres::Client) {
    use std::sync::atomic::{AtomicU32, Ordering};
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let url = std::env::var("PENLOG_PG").expect("PENLOG_PG names a Postgres to test on");
    let schema = format!("pen_test_{}_{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
    let mut config: postgres::Config = url.parse().unwrap();
    config.connect(postgres::NoTls).unwrap().batch_execute(&format!("create schema {schema}")).unwrap();
    config.options(&format!("-c search_path={schema}")).application_name(&schema);
    let other = config.connect(postgres::NoTls).unwrap();
    (cosys_penlog::PgEngine::connect(config, &store_key()).unwrap(), other)
}

/// Every engine, each on a folder of its own.
type Open = fn(&Path) -> Box<dyn Engine>;
fn engines() -> Vec<(&'static str, Open)> {
    vec![
        ("memory", |_| Box::new(MemoryEngine::default())),
        ("sqlite", |at| Box::new(SqlEngine::on(Connection::open(at.join("pen.db")).unwrap()).unwrap())),
        ("encrypted", |_| Box::new(Encrypted::open(MemoryEngine::default(), &store_key()).unwrap())),
        #[cfg(feature = "sqlcipher")]
        ("sqlcipher", |at| Box::new(SqlEngine::open(&at.join("pen.db"), &store_key()).unwrap())),
        #[cfg(feature = "rocksdb")]
        ("rocksdb", |at| Box::new(cosys_penlog::RocksEngine::in_folder(&at.join("pen"), &store_key()).unwrap())),
        #[cfg(feature = "postgres")]
        ("postgres", |_| Box::new(fresh_postgres().0)),
    ]
}

// Neighbours in key order, so a wrong bound on a range shows: `/` is just below `0`.
const KEYS: [&str; 10] = ["a/", "a/b", "a/b/c", "a/b0", "a0", "a%2F", "A/b", "b/", "b/o'c", "b/~"];

fn writes() -> impl Strategy<Value = Vec<Vec<Entry>>> {
    let entry = (prop::sample::select(&KEYS[..]), prop::collection::vec(any::<u8>(), 0..4));
    let write = prop::collection::vec(entry, 0..4).prop_map(|es| es.into_iter().map(|(k, v)| (k.to_owned(), v)).collect());
    prop::collection::vec(write, 1..7)
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 24, failure_persistence: None, ..ProptestConfig::default() })]

    #[test]
    fn an_engine_answers_as_a_map_in_memory(writes in writes()) {
        for (name, open) in engines() {
            let dir = tempdir().unwrap();
            let engine = open(dir.path());
            let model = MemoryEngine::default();
            for write in &writes {
                prop_assert_eq!(engine.write(write).is_ok(), model.write(write).is_ok(), "{}: {:?}", name, write);
                let keys: Vec<String> = KEYS.iter().chain(&["none", "a/b"]).map(|k| (*k).to_owned()).collect();
                prop_assert_eq!(engine.read(&keys), model.read(&keys), "{}", name);
                for prefix in ["a/", "a/b", "a", "b/", "c/", ""] {
                    prop_assert_eq!(engine.range(prefix), model.range(prefix), "{}: {}", name, prefix);
                }
                for prefix in ["a/", "a/b/", "b/", "c/", ""] {
                    let mut paged = Vec::new();
                    loop {
                        let page = engine.page(prefix, paged.last().map(|(k, _): &Entry| k.as_str())).unwrap();
                        if page.is_empty() {
                            break;
                        }
                        paged.extend(page);
                    }
                    paged.sort();
                    prop_assert_eq!(paged, model.range(prefix).unwrap(), "{}: {}", name, prefix);
                }
            }
        }
    }
}

#[test]
fn a_held_key_is_named_and_refuses_the_whole_write() {
    for (name, open) in engines() {
        let dir = tempdir().unwrap();
        let engine = open(dir.path());
        let entry = |k: &str| (k.to_owned(), vec![1]);
        engine.write(&[entry("x/1")]).unwrap();
        assert_eq!(engine.write(&[entry("x/0"), entry("x/1")]), Err(EngineError::Held("x/1".into())), "{name}");
        assert_eq!(engine.write(&[entry("x/2"), entry("x/2")]), Err(EngineError::Held("x/2".into())), "{name}");
        assert_eq!(engine.range("x/").unwrap().len(), 1, "{name}");
    }
}

#[test]
fn a_page_holds_only_so_much_and_the_pages_give_everything_once() {
    let small = (0..2300).map(|n| (format!("a/{n}"), vec![0]));
    let large = (0..5).map(|n| (format!("b/{n}"), vec![n; 5 << 20]));
    let all: Vec<Entry> = small.chain(large).chain([("c/1".into(), vec![])]).collect();
    for (name, open) in engines() {
        let dir = tempdir().unwrap();
        let engine = open(dir.path());
        for some in all.chunks(500) {
            engine.write(some).unwrap();
        }
        for (prefix, pages, count) in [("a/", 3, 2300), ("b/", 3, 5), ("c/", 1, 1), ("d/", 0, 0)] {
            let mut got: Vec<Vec<Entry>> = Vec::new();
            loop {
                let after = got.last().and_then(|page| page.last()).map(|(k, _)| k.as_str());
                let page = engine.page(prefix, after).unwrap();
                if page.is_empty() {
                    break;
                }
                got.push(page);
            }
            assert_eq!(got.len(), pages, "{name}: {prefix}");
            let mut got = got.concat();
            got.sort();
            assert!(got == engine.range(prefix).unwrap(), "{name}: {prefix}");
            assert_eq!(got.len(), count, "{name}: {prefix}");
        }
    }
}

/// The server drops every connection, as it does when it is restarted.
#[cfg(feature = "postgres")]
#[test]
fn postgres_is_found_again_after_it_dropped_the_connection_and_refuses_a_change() {
    let (engine, mut other) = fresh_postgres();
    engine.write(&[("x/1".into(), vec![1])]).unwrap();
    for text in ["update pen set v = ''", "delete from pen", "truncate pen"] {
        let why = other.execute(text, &[]).unwrap_err();
        assert!(why.as_db_error().unwrap().message().contains("written in pen"), "{text}");
    }
    let seen: String = other.query_one("select string_agg(k || encode(v, 'escape'), '') from pen", &[]).unwrap().get(0);
    assert!(!seen.contains("x/1"));
    let schema: String = other.query_one("select current_schema()::text", &[]).unwrap().get(0);
    let dropped = other
        .execute("select pg_terminate_backend(pid) from pg_stat_activity where application_name = $1 and pid <> pg_backend_pid()", &[&schema])
        .unwrap();
    assert_eq!(dropped, 1);
    // A call that was under way when the connection went may fail. The one after it does not.
    let _ = engine.read(&["x/1".into()]);
    assert_eq!(engine.read(&["x/1".into()]).unwrap(), [Some(vec![1])]);
    engine.write(&[("x/2".into(), vec![2])]).unwrap();
}

#[test]
fn of_writes_made_at_once_to_one_key_one_lands_and_a_long_write_lands_whole() {
    for (name, open) in engines() {
        let dir = tempdir().unwrap();
        let engine = open(dir.path());
        let start = Barrier::new(4);
        let won: usize = std::thread::scope(|s| {
            let tries: Vec<_> = (0..4u8)
                .map(|i| {
                    let (engine, start) = (&engine, &start);
                    s.spawn(move || {
                        start.wait();
                        engine.write(&[("race".into(), vec![i]), (format!("race/{i}"), vec![])]).is_ok()
                    })
                })
                .collect();
            tries.into_iter().map(|t| usize::from(t.join().unwrap())).sum()
        });
        assert_eq!((won, engine.range("race/").unwrap().len()), (1, 1), "{name}");

        let mut many: Vec<Entry> = (0..1500u32).map(|i| (format!("m/{i}"), i.to_le_bytes().to_vec())).collect();
        many.push(("big".into(), vec![7; 3 << 20]));
        engine.write(&many).unwrap();
        assert_eq!(engine.range("m/").unwrap().len(), 1500, "{name}");
        assert_eq!(engine.read(&["big".into()]).unwrap()[0].as_ref().map(Vec::len), Some(3 << 20), "{name}");
    }
}

/// Every byte in a folder, file by file.
fn on_disk(at: &Path) -> Vec<u8> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(at).unwrap() {
        let path = entry.unwrap().path();
        out.extend(if path.is_dir() { on_disk(&path) } else { std::fs::read(path).unwrap() });
    }
    out
}

fn holds(bytes: &[u8], what: &[u8]) -> bool {
    bytes.windows(what.len()).any(|w| w == what)
}

#[test]
fn an_encrypted_store_shows_no_key_or_value_and_opens_with_its_own_key_only() {
    type Reopen = fn(&Path, &Key) -> Result<Box<dyn Engine>, EngineError>;
    let stores: Vec<(&str, Reopen)> = vec![
        #[cfg(feature = "sqlcipher")]
        ("sqlcipher", |at, key| Ok(Box::new(SqlEngine::open(&at.join("pen.db"), key)?))),
        #[cfg(feature = "rocksdb")]
        ("rocksdb", |at, key| Ok(Box::new(cosys_penlog::RocksEngine::in_folder(&at.join("pen"), key)?))),
    ];
    for (name, open) in stores {
        let dir = tempdir().unwrap();
        let entry = ("e/concept-in-the-key/id".to_owned(), b"value-in-the-entry".to_vec());
        for round in 0..2 {
            let engine = open(dir.path(), &store_key()).unwrap();
            if round == 0 {
                engine.write(std::slice::from_ref(&entry)).unwrap();
            }
            assert_eq!(engine.range("e/").unwrap(), vec![entry.clone()], "{name}");
        }
        let bytes = on_disk(dir.path());
        assert!(bytes.len() > 100);
        assert!(!holds(&bytes, b"concept-in-the-key") && !holds(&bytes, b"value-in-the-entry"), "{name}");
        assert_eq!(open(dir.path(), &Key::from_bytes([8; 32])).err(), Some(EngineError::Unreadable), "{name}");
        assert_eq!(open(dir.path(), &store_key()).unwrap().range("e/").unwrap().len(), 1, "{name}");
    }
}

#[test]
fn an_entry_moved_or_changed_under_the_encryption_does_not_open() {
    let under = Arc::new(MemoryEngine::default());
    let engine = Encrypted::open(under.clone(), &store_key()).unwrap();
    engine.write(&[("r/a".into(), b"one".to_vec()), ("r/b".into(), b"two".to_vec())]).unwrap();
    let mut held = under.range("").unwrap();
    held.retain(|(name, _)| name != "proof");
    let swapped = MemoryEngine::default();
    swapped.write(&[(held[0].0.clone(), held[1].1.clone())]).unwrap();
    assert_eq!(Encrypted::open(swapped, &store_key()).unwrap().range("r/"), Err(EngineError::Unreadable));
    for at in [0, 30, held[0].1.len() - 1] {
        let mut value = held[0].1.clone();
        value[at] ^= 1;
        let changed = MemoryEngine::default();
        changed.write(&[(held[0].0.clone(), value)]).unwrap();
        assert_eq!(Encrypted::open(changed, &store_key()).unwrap().range("r/"), Err(EngineError::Unreadable));
    }
}

#[test]
fn a_wrong_key_is_refused_when_the_store_is_opened() {
    let under = Arc::new(MemoryEngine::default());
    drop(Encrypted::open(under.clone(), &store_key()).unwrap());
    let other = Encrypted::open(under.clone(), &Key::from_bytes([8; 32]));
    assert_eq!(other.err(), Some(EngineError::Unreadable));
    assert!(Encrypted::open(under, &store_key()).is_ok());
}

#[test]
fn an_entrys_size_shows_in_steps() {
    let size = |value: &[u8]| {
        let under = Arc::new(MemoryEngine::default());
        Encrypted::open(under.clone(), &store_key()).unwrap().write(&[("k".into(), value.to_vec())]).unwrap();
        under.range("").unwrap().iter().find(|(k, _)| k != "proof").unwrap().1.len()
    };
    assert_eq!(size(b""), size(&[1; 50]));
    assert!(size(&[1; 60]) > size(b""));
}

#[test]
fn sqlite_itself_refuses_a_change() {
    let dir = tempdir().unwrap();
    let at = dir.path().join("pen.db");
    let engine = SqlEngine::on(Connection::open(&at).unwrap()).unwrap();
    engine.write(&[("k".into(), vec![1])]).unwrap();
    let other = Connection::open(&at).unwrap();
    for text in ["update pen set v = x'00'", "delete from pen", "insert or replace into pen values ('k', x'00')"] {
        assert!(other.execute(text, []).is_err(), "{text}");
    }
    assert_eq!(engine.read(&["k".into()]).unwrap(), vec![Some(vec![1])]);
}

#[test]
fn a_vault_keeps_the_first_key_and_forgets_a_destroyed_one() {
    let dir = tempdir().unwrap();
    let at = dir.path().join("vault.db");
    let vaults: Vec<Box<dyn Vault>> =
        vec![Box::new(MemoryVault::default()), Box::new(SqlVault::on(Connection::open(&at).unwrap()).unwrap())];
    let (first, second) = (Key::from_bytes(*b"the-first-key-is-32-bytes-long!!"), Key::from_bytes(*b"the-other-key-is-32-bytes-long!!"));
    let named = |id: &str, key: &Key| Keys::from([(id.to_owned(), key.clone())]);
    let ids = ["a".to_owned(), "b".to_owned()];
    for vault in vaults {
        vault.put(&named("a", &first)).unwrap();
        vault.put(&named("a", &second)).unwrap();
        vault.put(&named("b", &second)).unwrap();
        assert_eq!(vault.get(&ids).unwrap(), Keys::from([("a".into(), first.clone()), ("b".into(), second.clone())]));
        vault.destroy(&ids[..1]).unwrap();
        vault.destroy(&ids[..1]).unwrap();
        assert_eq!(vault.get(&ids).unwrap(), named("b", &second));
    }
    // This file is not encrypted, so the key that stays can be found in it and the destroyed one cannot.
    let bytes = on_disk(dir.path());
    assert!(holds(&bytes, second.as_bytes()));
    assert!(!holds(&bytes, first.as_bytes()));
}

#[test]
fn a_vault_says_when_another_reader_may_still_hold_a_destroyed_key() {
    let dir = tempdir().unwrap();
    let at = dir.path().join("vault.db");
    let vault = SqlVault::on(Connection::open(&at).unwrap()).unwrap();
    vault.put(&Keys::from([("a".into(), store_key())])).unwrap();
    let reader = Connection::open(&at).unwrap();
    reader.execute_batch("begin; select * from vault;").unwrap();
    assert_eq!(vault.destroy(&["a".into()]), Err(cosys_penlog::VaultError::TraceRemains));
    reader.execute_batch("commit").unwrap();
    assert_eq!(vault.destroy(&["a".into()]), Ok(()));
}

#[test]
fn a_store_is_laid_out_as_the_vectors_say() {
    let all: serde_json::Value = serde_json::from_str(include_str!("../../../packages/penlog/vectors/disk.json")).unwrap();
    let bytes = |v: &serde_json::Value| -> Vec<u8> {
        let hex = v.as_str().unwrap();
        (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect()
    };
    let key = Key::from_bytes(bytes(&all["storeKey"]).try_into().unwrap());
    let entries = all["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 4);
    let (theirs, ours) = (Arc::new(MemoryEngine::default()), Arc::new(MemoryEngine::default()));
    theirs.write(&[("proof".into(), bytes(&all["proof"]))]).unwrap();
    for e in entries {
        theirs.write(&[(e["name"].as_str().unwrap().into(), bytes(&e["sealed"]))]).unwrap();
    }
    let read = Encrypted::open(theirs.clone(), &key).unwrap();
    let written = Encrypted::open(ours.clone(), &key).unwrap();
    for e in entries {
        let name = e["key"].as_str().unwrap().to_owned();
        assert_eq!(read.read(std::slice::from_ref(&name)).unwrap(), [Some(bytes(&e["value"]))]);
        written.write(&[(name, bytes(&e["value"]))]).unwrap();
    }
    let layout = |of: &MemoryEngine| of.range("").unwrap().into_iter().map(|(k, v)| (k, v.len())).collect::<Vec<_>>();
    assert_eq!(layout(&ours), layout(&theirs));
}
