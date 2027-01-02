//! PenLog beside tables whose rows are overwritten in place, with and without a signature and encryption. From the
//! crate's folder:
//!
//! ```sh
//! cargo run --release --example in_place --features rocksdb,sqlcipher -- 100000 /a/folder/on/the/disk
//! ```
//!
//! Every entity is updated 100 times, 1,000 updates in a write, each synced. A table keeps one row for an entity, so what it held
//! before is gone. The signed table does to each row what PenLog does to each record, by the same functions and on every core: the row
//! is encrypted under a key of its own, which is on the disk first in a file of its own, and then it is signed.

use std::path::{Path, PathBuf};
use std::time::Instant;

use cosys_penlog::*;
use rusqlite::{params, Connection};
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

const TOGETHER: usize = 1000;
const VERSIONS: usize = 100;

fn signer() -> MemorySigner {
    MemorySigner::from_secret([7; 32])
}
fn disk_key() -> Key {
    Key::from_bytes([1; 32])
}
fn draft(i: usize, entities: usize) -> Draft {
    let body = json!({ "n": i, "place": "rooftop", "note": "words of a note that is of an ordinary length" });
    Draft { concept: "reading@1".into(), stamp: i as i64, entity: format!("e{}", i % entities), refs: vec![], body }
}

trait Kept {
    /// Updates entities that differ from one another.
    fn update(&mut self, drafts: Vec<Draft>);
    /// The number that the latest of this entity holds.
    fn latest(&mut self, entity: &str) -> i64;
}

fn file(path: &Path, encrypted: bool, table: &str) -> Connection {
    let file = Connection::open(path).unwrap();
    if encrypted {
        let key: String = disk_key().as_bytes().iter().map(|b| format!("{b:02x}")).collect();
        file.execute_batch(&format!("pragma key = \"x'{key}'\"")).unwrap();
    }
    file.execute_batch(&format!("pragma journal_mode = wal; pragma cache_size = -16000; pragma synchronous = full; pragma secure_delete = on; {table}"))
        .unwrap();
    file
}

struct Table(Connection);
impl Table {
    fn at(folder: &Path, encrypted: bool) -> Table {
        Table(file(&folder.join("rows.db"), encrypted, "create table rec (entity text primary key, stamp int, body text) without rowid"))
    }
}
impl Kept for Table {
    fn update(&mut self, drafts: Vec<Draft>) {
        let work = self.0.transaction().unwrap();
        for d in drafts {
            work.prepare_cached("insert or replace into rec values (?, ?, ?)").unwrap().execute(params![d.entity, d.stamp, d.body.to_string()]).unwrap();
        }
        work.commit().unwrap();
    }
    fn latest(&mut self, entity: &str) -> i64 {
        let body: String = self.0.prepare_cached("select body from rec where entity = ?").unwrap().query_row([entity], |row| row.get(0)).unwrap();
        serde_json::from_str::<serde_json::Value>(&body).unwrap()["n"].as_i64().unwrap()
    }
}

struct Signed {
    rows: Connection,
    keys: Connection,
}
impl Signed {
    fn at(folder: &Path) -> Signed {
        let rows = "create table rec (entity text primary key, id text, author text, stamp int, body text) without rowid";
        let keys = "create table keys (entity text primary key, key blob) without rowid";
        Signed { rows: file(&folder.join("rows.db"), true, rows), keys: file(&folder.join("keys.db"), true, keys) }
    }
}
impl Kept for Signed {
    fn update(&mut self, drafts: Vec<Draft>) {
        let one = |d: &Draft| {
            let key = Key::random().unwrap();
            (seal(d, &signer(), &key).unwrap(), key)
        };
        let cores = std::thread::available_parallelism().unwrap().get();
        let made: Vec<(Record, Key)> = if drafts.len() == 1 {
            drafts.iter().map(one).collect()
        } else {
            std::thread::scope(|s| {
                let parts: Vec<_> = drafts.chunks(drafts.len().div_ceil(cores)).map(|some| s.spawn(move || some.iter().map(one).collect::<Vec<_>>())).collect();
                parts.into_iter().flat_map(|x| x.join().unwrap()).collect()
            })
        };
        let work = self.keys.transaction().unwrap();
        for (d, (_, key)) in drafts.iter().zip(&made) {
            work.prepare_cached("insert or replace into keys values (?, ?)").unwrap().execute(params![d.entity, key.as_bytes()]).unwrap();
        }
        work.commit().unwrap();
        let work = self.rows.transaction().unwrap();
        for (d, (r, _)) in drafts.iter().zip(&made) {
            let row = params![d.entity, r.id, r.author, r.stamp, r.body.to_string()];
            work.prepare_cached("insert or replace into rec values (?, ?, ?, ?, ?)").unwrap().execute(row).unwrap();
        }
        work.commit().unwrap();
    }
    fn latest(&mut self, entity: &str) -> i64 {
        let key: [u8; 32] = self.keys.prepare_cached("select key from keys where entity = ?").unwrap().query_row([entity], |row| row.get(0)).unwrap();
        let record = self.rows.prepare_cached("select id, author, stamp, body from rec where entity = ?").unwrap().query_row([entity], |row| {
            Ok(Record {
                id: row.get(0)?,
                concept: "reading@1".into(),
                author: row.get(1)?,
                stamp: row.get(2)?,
                entity: String::new(),
                refs: vec![],
                body: serde_json::from_str(&row.get::<_, String>(3)?).unwrap(),
            })
        });
        open(&record.unwrap(), &Key::from_bytes(key)).unwrap().body["n"].as_i64().unwrap()
    }
}

struct PenLog {
    log: Log,
    last: std::collections::HashMap<String, String>,
}
impl PenLog {
    fn at(folder: &Path, engine: Box<dyn Engine>) -> PenLog {
        let vault = Box::new(SqlVault::open(&folder.join("vault.db"), &disk_key()).unwrap());
        let index = Box::new(vault.index().unwrap());
        let parts = Parts { engine, vault, door: Box::new(Any), signer: Some(Box::new(signer())), interest: None };
        PenLog { log: Log::open_with(parts, index).unwrap(), last: Default::default() }
    }
}
impl Kept for PenLog {
    fn update(&mut self, mut drafts: Vec<Draft>) {
        for d in &mut drafts {
            d.refs = self.last.get(&d.entity).map(|id| ("supersedes", id.as_str()).into()).into_iter().collect();
        }
        for (d, id) in drafts.iter().zip(self.log.append(&drafts).unwrap()) {
            self.last.insert(d.entity.clone(), id);
        }
    }
    fn latest(&mut self, entity: &str) -> i64 {
        let heads = self.log.heads("reading@1", entity).unwrap();
        assert_eq!(heads.rows.len(), 1);
        heads.rows[0].record.body["n"].as_i64().unwrap()
    }
}

fn median(times: usize, mut work: impl FnMut(usize)) -> f64 {
    let mut all: Vec<f64> = (0..times)
        .map(|i| {
            let start = Instant::now();
            work(i);
            start.elapsed().as_secs_f64() * 1e3
        })
        .collect();
    all.sort_by(f64::total_cmp);
    all[times / 2]
}
fn size(folder: &Path) -> f64 {
    let all = std::fs::read_dir(folder).unwrap().map(|entry| entry.unwrap().path());
    all.map(|path| if path.is_dir() { size(&path) } else { path.metadata().unwrap().len() as f64 / 1e6 }).sum()
}

type Made = (&'static str, fn(&Path) -> Box<dyn Kept>);

fn main() {
    let mut given = std::env::args().skip(1);
    let n: usize = given.next().and_then(|n| n.parse().ok()).filter(|n| *n >= TOGETHER * VERSIONS && n % (TOGETHER * VERSIONS) == 0).expect("how many updates, in steps of 100,000");
    let root = PathBuf::from(given.next().expect("a folder on the disk to measure, which is made and must not be there"));
    std::fs::create_dir(&root).expect("a folder that is not there yet");
    let entities = n / VERSIONS;
    let stores: Vec<Made> = vec![
        ("table", |at| Box::new(Table::at(at, false))),
        ("table in an encrypted file", |at| Box::new(Table::at(at, true))),
        ("table, signed and encrypted", |at| Box::new(Signed::at(at))),
        ("PenLog on SQLite", |at| Box::new(PenLog::at(at, Box::new(SqlEngine::open(&at.join("pen.db"), &disk_key()).unwrap())))),
        #[cfg(feature = "rocksdb")]
        ("PenLog on RocksDB", |at| Box::new(PenLog::at(at, Box::new(RocksEngine::in_folder(&at.join("pen"), &disk_key()).unwrap())))),
    ];
    println!("{n} updates of {entities} entities, {TOGETHER} in a write");
    println!("{:<30}{:>16}{:>12}{:>16}{:>18}", "", "updates a second", "MB", "one update, ms", "read the latest, ms");
    for (name, make) in stores {
        let at = root.join("store");
        std::fs::create_dir(&at).unwrap();
        let mut kept = make(&at);
        let mut spent = 0.0;
        for from in (0..n).step_by(TOGETHER) {
            let drafts = (from..from + TOGETHER).map(|i| draft(i, entities)).collect();
            let start = Instant::now();
            kept.update(drafts);
            spent += start.elapsed().as_secs_f64();
        }
        let bytes = size(&at);
        let read = median(1001, |i| {
            let entity = i * 7919 % entities;
            assert_eq!(kept.latest(&format!("e{entity}")), (n - entities + entity) as i64);
        });
        let one = median(301, |i| kept.update(vec![draft(n + i, entities)]));
        println!("{name:<30}{:>16.0}{bytes:>12.1}{one:>16.2}{read:>18.3}", n as f64 / spent);
        drop(kept);
        std::fs::remove_dir_all(&at).unwrap();
    }
    std::fs::remove_dir(&root).unwrap();
}
