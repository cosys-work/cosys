//! A log moved from the store an app came with to one chosen later.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use cosys_penlog::*;
use rusqlite::Connection;
use serde_json::json;
use tempfile::tempdir;

struct Open;
impl Door for Open {
    fn may_write(&self, _: &Record) -> Verdict {
        Verdict::Yes
    }
    fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
        Ok(content)
    }
}

type Shared = Arc<dyn Engine>;

fn log(engine: &Shared, vault: &Arc<MemoryVault>) -> Log {
    let signer = Some(Box::new(MemorySigner::from_secret([1; 32])) as _);
    let (engine, vault) = (Box::new(engine.clone()), Box::new(vault.clone()));
    Log::open(Parts { engine, vault, door: Box::new(Open), signer, interest: None }).unwrap()
}

fn add(log: &Log, stamps: std::ops::Range<i64>) -> Vec<String> {
    let draft = |n| Draft { concept: "reading@1".into(), stamp: n, entity: "sensor:1".into(), refs: vec![], body: json!({ "n": n }) };
    log.append(&stamps.map(draft).collect::<Vec<_>>()).unwrap()
}

fn rows(log: &Log) -> Vec<(String, bool)> {
    let mut rows: Vec<_> = log.scan(&Scan::default()).unwrap().into_iter().map(|r| (r.record.id, r.content == Content::Open)).collect();
    rows.sort();
    rows
}

fn encrypted() -> Shared {
    Arc::new(Encrypted::open(MemoryEngine::default(), &Key::from_bytes([9; 32])).unwrap())
}
fn sqlite() -> Shared {
    Arc::new(SqlEngine::on(Connection::open_in_memory().unwrap()).unwrap())
}

#[test]
fn a_log_moves_whole_and_moving_back_copies_only_what_came_since() {
    let dir = tempdir().unwrap();
    let choice = Choice::at(dir.path().join("store"));
    let vault = Arc::new(MemoryVault::default());
    let (first, second) = (encrypted(), sqlite());
    assert_eq!(choice.name().unwrap(), None);

    let here = log(&first, &vault);
    let ids = add(&here, 0..1100);
    add(&here, 2500..2510);
    here.cut("reading@1").unwrap();
    here.redact(&ids[..1], 3000).unwrap();
    let (held, point) = (rows(&here), here.point().unwrap());
    drop(here);

    choice.change("sqlite", &*first, &*second).unwrap();
    assert_eq!(choice.name().unwrap().as_deref(), Some("sqlite"));
    // Every kind of entry came, so a kind that the log learns to write later cannot be forgotten.
    assert_eq!(second.range("").unwrap(), first.range("").unwrap());
    let there = log(&second, &vault);
    assert_eq!(rows(&there), held);
    assert_eq!(there.point().unwrap(), point);
    add(&there, 4000..4001);
    let held = rows(&there);
    drop(there);

    let copied = choice.change("rocksdb", &*second, &*first).unwrap();
    assert!((1..12).contains(&copied), "{copied}");
    assert_eq!(rows(&log(&first, &vault)), held);
}

/// Fails once it has taken so many writes.
struct Failing(Shared, AtomicUsize);
impl Engine for Failing {
    fn read(&self, keys: &[String]) -> Result<Vec<Option<Vec<u8>>>, EngineError> {
        self.0.read(keys)
    }
    fn range(&self, prefix: &str) -> Result<Vec<Entry>, EngineError> {
        self.0.range(prefix)
    }
    fn write(&self, entries: &[Entry]) -> Result<(), EngineError> {
        let left = self.1.try_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_sub(1));
        left.map_err(|_| EngineError::Failed("no power".into()))?;
        self.0.write(entries)
    }
}

#[test]
fn a_move_cut_short_leaves_the_old_store_in_use_and_can_be_done_again() {
    let dir = tempdir().unwrap();
    let choice = Choice::at(dir.path().join("store"));
    let vault = Arc::new(MemoryVault::default());
    let first = encrypted();
    add(&log(&first, &vault), 0..50);
    let mut tries = 0;
    for writes in 0.. {
        tries = writes;
        let failing = Failing(sqlite(), AtomicUsize::new(writes));
        let done = choice.change("sqlite", &*first, &failing).is_ok();
        assert_eq!(choice.name().unwrap().is_some(), done);
        if done {
            break;
        }
        choice.change("other", &*first, &*failing.0).unwrap();
        assert_eq!(failing.0.range("").unwrap(), first.range("").unwrap());
        std::fs::remove_file(dir.path().join("store")).unwrap();
    }
    assert!(tries > 3);

    let odd = sqlite();
    odd.write(&[("n/1".into(), vec![7])]).unwrap();
    assert_eq!(choice.change("odd", &*first, &*odd), Err(EngineError::Held("n/1".into())));
    assert_eq!(choice.name().unwrap().as_deref(), Some("sqlite"));
}

#[test]
fn a_choice_that_cannot_be_read_is_never_taken_for_none() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("store");
    let choice = Choice::at(&file);
    for text in ["", "postgres", "Post gres\n", "../x\n"] {
        std::fs::write(&file, text).unwrap();
        assert!(choice.name().is_err(), "{text:?}");
    }
    let (from, to) = (MemoryEngine::default(), MemoryEngine::default());
    assert!(choice.change("../x", &from, &to).is_err());
    choice.change("postgres", &from, &to).unwrap();
    assert_eq!(choice.name().unwrap().as_deref(), Some("postgres"));
}
