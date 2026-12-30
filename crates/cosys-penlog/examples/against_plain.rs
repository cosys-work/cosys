//! PenLog against a plain store that does the same. From the crate's folder:
//!
//! ```sh
//! cargo run --release --example against_plain --features rocksdb,sqlcipher -- 3000 /a/folder/on/the/disk
//! ```
//!
//! The plain store is what a careful program would write by hand. It keeps a row for each record in SQLite, signed and sealed
//! by the same functions, and the key of each in a file of its own. A key is on the disk before its record is. A redaction
//! deletes the key, and takes it out of the write-ahead file before it returns. Whatever is pulled has its signature checked.
//! Both files are encrypted, as PenLog's are.
//!
//! With the feature `postgres` it can also compare a plain store in a Postgres behind PostgREST, and PenLog with its log in that
//! Postgres. PostgREST has to serve the schemas `plain_here` and `plain_there`, which are made anew, as is `penlog_here`:
//!
//! ```sh
//! PENLOG_PG=postgres://user@127.0.0.1/bench POSTGREST=127.0.0.1:3000 cargo run ... --features sqlcipher,postgres -- 3000 /a/folder
//! ```

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::Instant;

use cosys_penlog::*;
use rusqlite::{params, Connection};
use serde_json::{json, Value};

#[cfg(feature = "postgres")]
mod over_http;

struct Any;
impl Door for Any {
    fn may_write(&self, _: &Record) -> Verdict {
        Verdict::Yes
    }
    fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
        Ok(content)
    }
}

const CONCEPT: &str = "reading@1";
/// How many records are saved together, and how many are about one entity.
const TOGETHER: usize = 1000;
const OF_ONE: usize = 25;

fn signer() -> MemorySigner {
    MemorySigner::from_secret([7; 32])
}
fn disk_key() -> Key {
    Key::from_bytes([1; 32])
}
fn draft(i: usize, entities: usize) -> Draft {
    let body = json!({ "n": i, "place": "rooftop", "note": "words of a note that is of an ordinary length" });
    Draft { concept: CONCEPT.into(), stamp: i as i64, entity: format!("e{}", i % entities), refs: vec![], body }
}

/// What both stores can be asked to do.
trait Kept {
    fn save(&mut self, drafts: &[Draft]) -> Vec<String>;
    /// How many records of this entity nothing replaced.
    fn latest(&mut self, entity: &str) -> usize;
    fn redact(&mut self, ids: &[String]);
    fn send(&mut self) -> MemoryRemote;
    fn pull(&mut self, remote: &MemoryRemote);
}

struct PenLog(Log);
impl Kept for PenLog {
    fn save(&mut self, drafts: &[Draft]) -> Vec<String> {
        self.0.append(drafts).unwrap()
    }
    fn latest(&mut self, entity: &str) -> usize {
        self.0.heads(CONCEPT, entity).unwrap().rows.len()
    }
    fn redact(&mut self, ids: &[String]) {
        self.0.redact(ids, 9).unwrap();
    }
    fn send(&mut self) -> MemoryRemote {
        let remote = MemoryRemote::default();
        self.0.push(&remote).unwrap();
        remote
    }
    fn pull(&mut self, remote: &MemoryRemote) {
        assert_eq!(self.0.pull(remote, None).unwrap().refused, vec![]);
    }
}

struct Plain {
    rows: Connection,
    keys: Connection,
}
impl Plain {
    fn at(folder: &Path) -> Plain {
        let open = |name: &str, table: &str| {
            let file = Connection::open(folder.join(name)).unwrap();
            let key: String = disk_key().as_bytes().iter().map(|b| format!("{b:02x}")).collect();
            file.execute_batch(&format!(
                "pragma key = \"x'{key}'\"; pragma journal_mode = wal; pragma cache_size = -16000; pragma synchronous = full; pragma secure_delete = on; {table}"
            ))
            .unwrap();
            file
        };
        let rows = "create table if not exists rec (id text primary key, concept text, author text, stamp int, refs text, body text) without rowid;
                    create index if not exists by_concept on rec (concept);";
        let keys = "create table if not exists keys (id text primary key, key blob) without rowid;";
        Plain { rows: open("rows.db", rows), keys: open("keys.db", keys) }
    }
    fn insert(&mut self, records: &[Record]) {
        let work = self.rows.transaction().unwrap();
        for r in records {
            let refs: Vec<Value> = r.refs.iter().map(|x| json!([x.role, x.target])).collect();
            let row = params![r.id, r.concept, r.author, r.stamp, Value::from(refs).to_string(), r.body.to_string()];
            work.prepare_cached("insert or ignore into rec values (?, ?, ?, ?, ?, ?)").unwrap().execute(row).unwrap();
        }
        work.commit().unwrap();
    }
    fn records(&self, concept: Option<&str>) -> Vec<Record> {
        let text = "select id, concept, author, stamp, refs, body from rec where ?1 is null or concept = ?1";
        let mut statement = self.rows.prepare_cached(text).unwrap();
        let rows = statement.query_map([concept], |row| {
            let refs: Vec<(String, String)> = serde_json::from_str(&row.get::<_, String>(4)?).unwrap();
            Ok(Record {
                id: row.get(0)?,
                concept: row.get(1)?,
                author: row.get(2)?,
                stamp: row.get(3)?,
                entity: String::new(),
                refs: refs.iter().map(|(role, target)| (role.as_str(), target.as_str()).into()).collect(),
                body: serde_json::from_str(&row.get::<_, String>(5)?).unwrap(),
            })
        });
        rows.unwrap().map(Result::unwrap).collect()
    }
}
impl Kept for Plain {
    fn save(&mut self, drafts: &[Draft]) -> Vec<String> {
        let made: Vec<(Record, Key)> = drafts
            .iter()
            .map(|draft| {
                let key = Key::random().unwrap();
                (seal(draft, &signer(), &key).unwrap(), key)
            })
            .collect();
        let work = self.keys.transaction().unwrap();
        for (r, key) in &made {
            work.prepare_cached("insert into keys values (?, ?)").unwrap().execute(params![r.id, key.as_bytes()]).unwrap();
        }
        work.commit().unwrap();
        let records: Vec<Record> = made.into_iter().map(|(r, _)| r).collect();
        self.insert(&records);
        records.into_iter().map(|r| r.id).collect()
    }
    fn latest(&mut self, entity: &str) -> usize {
        let mut key_of = self.keys.prepare_cached("select key from keys where id = ?").unwrap();
        let (mut replaced, mut found) = (HashSet::new(), Vec::new());
        for r in self.records(Some(CONCEPT)) {
            let Ok(key) = key_of.query_row([&r.id], |row| row.get::<_, [u8; 32]>(0)) else { continue };
            if open(&r, &Key::from_bytes(key)).unwrap().entity == entity {
                replaced.extend(r.refs.iter().map(|x| x.target.clone()));
                found.push(r.id);
            }
        }
        found.iter().filter(|id| !replaced.contains(*id)).count()
    }
    fn redact(&mut self, ids: &[String]) {
        let of = |id: &String| KeyMove { record: id.clone(), under: id.clone(), to: None };
        let moves: Vec<Record> = ids.iter().map(|id| move_key(&of(id), 9, &signer()).unwrap()).collect();
        self.insert(&moves);
        let work = self.keys.transaction().unwrap();
        for id in ids {
            work.prepare_cached("delete from keys where id = ?").unwrap().execute([id]).unwrap();
        }
        work.commit().unwrap();
        self.keys.query_row("pragma wal_checkpoint(truncate)", [], |_| Ok(())).unwrap();
    }
    /// Its rows in the same tiles, so that both are sent the same bytes.
    fn send(&mut self) -> MemoryRemote {
        let remote = MemoryRemote::default();
        let mut records = self.records(Some(CONCEPT));
        records.sort_by_key(|r| r.stamp);
        for some in records.chunks(TOGETHER) {
            let tile = Tile::pack(some.to_vec()).unwrap();
            remote.put(&tile.id, &tile.bytes).unwrap();
        }
        remote
    }
    fn pull(&mut self, remote: &MemoryRemote) {
        for name in remote.list().unwrap() {
            let tile = Tile::read(&remote.get(&name).unwrap().unwrap()).unwrap();
            let held = |id: &str| self.rows.prepare_cached("select 1 from rec where id = ?").unwrap().exists([id]).unwrap();
            let fresh: Vec<Record> = tile.records.into_iter().filter(|r| !held(&r.id)).collect();
            fresh.iter().for_each(|r| drop(check(r).unwrap()));
            self.insert(&fresh);
        }
    }
}

/// The median time in milliseconds.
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
    let bytes = std::fs::read_dir(folder).unwrap().map(|entry| {
        let path = entry.unwrap().path();
        if path.is_dir() { size(&path) } else { path.metadata().unwrap().len() as f64 / 1e6 }
    });
    bytes.sum()
}

const ROWS: [&str; 9] = [
    "save all, 1,000 at a time",
    "save one",
    "read one entity, first time",
    "read one entity again",
    "first pull",
    "pull with nothing new",
    "redact one",
    "redact 500",
    "open again, read one entity",
];

fn run(n: usize, folder: &Path, make: &dyn Fn(&Path) -> Box<dyn Kept>) -> ([f64; 9], f64) {
    let (here, there) = (folder.join("here"), folder.join("there"));
    std::fs::create_dir_all(&here).unwrap();
    std::fs::create_dir_all(&there).unwrap();
    let entities = (n / OF_ONE).max(1);
    let drafts: Vec<Draft> = (0..n).map(|i| draft(i, entities)).collect();
    let mut kept = make(&here);
    let mut ids = Vec::new();
    let all = median(1, |_| drafts.chunks(TOGETHER).for_each(|some| ids.extend(kept.save(some))));
    let one = median(101, |i| drop(kept.save(&[Draft { entity: "another".into(), ..draft(n + i, entities) }])));
    let mut read = |times| median(times, |i| assert_eq!(kept.latest(&format!("e{i}")), OF_ONE));
    let (first, again) = (read(1), read(5));
    let bytes = size(&here);
    let remote = kept.send();
    let mut other = make(&there);
    let pull = median(1, |_| other.pull(&remote));
    let idle = median(3, |_| other.pull(&remote));
    let redact = median(101, |i| kept.redact(&ids[i..=i]));
    let many = median(3, |i| kept.redact(&ids[n - 1500 + 500 * i..][..500]));
    drop(kept);
    let reopen = median(3, |_| assert!(make(&here).latest("e1") > 0));
    ([all, one, first, again, pull, idle, redact, many, reopen], bytes)
}

type Made = (&'static str, Box<dyn Fn(&Path) -> Box<dyn Kept>>);

fn main() {
    let mut given = std::env::args().skip(1);
    let n: usize = given.next().and_then(|n| n.parse().ok()).filter(|n| *n >= 3000 && n % OF_ONE == 0).expect("how many records: 3000 or more, in steps of 25");
    // Not a folder in memory: the waits for the disk are most of what is measured.
    let root = PathBuf::from(given.next().expect("a folder on the disk to measure, which is made and must not be there"));
    std::fs::create_dir(&root).expect("a folder that is not there yet");

    let log = |engine: Box<dyn Engine>, at: &Path| -> Box<dyn Kept> {
        let vault = Box::new(SqlVault::open(&at.join("vault.db"), &disk_key()).unwrap());
        let index = Box::new(vault.index().unwrap());
        let parts = Parts { engine, vault, door: Box::new(Any), signer: Some(Box::new(signer())), interest: None };
        Box::new(PenLog(Log::open_with(parts, index).unwrap()))
    };
    #[allow(unused_mut)]
    let mut stores: Vec<Made> = vec![
        ("plain", Box::new(|at| Box::new(Plain::at(at)))),
        ("sqlite", Box::new(move |at| log(Box::new(SqlEngine::open(&at.join("pen.db"), &disk_key()).unwrap()), at))),
        #[cfg(feature = "rocksdb")]
        ("rocksdb", Box::new(move |at| log(Box::new(RocksEngine::in_folder(&at.join("pen"), &disk_key()).unwrap()), at))),
    ];
    #[cfg(feature = "postgres")]
    if let (Ok(url), Ok(address)) = (std::env::var("PENLOG_PG"), std::env::var("POSTGREST")) {
        let part = |at: &Path| at.file_name().unwrap().to_str().unwrap().to_owned();
        over_http::lay_out(&url);
        stores.push(("plain, PostgREST", Box::new(move |at| Box::new(over_http::OverHttp::at(&address, &format!("plain_{}", part(at)))))));
        ["penlog_here", "penlog_there"].iter().for_each(|schema| over_http::fresh(&url, schema, ""));
        stores.push(("postgres", Box::new(move |at| {
            let mut config: postgres::Config = url.parse().unwrap();
            config.options(&format!("-c search_path=penlog_{}", part(at)));
            log(Box::new(PgEngine::connect(config, &disk_key()).unwrap()), at)
        })));
    }
    let found: Vec<_> = stores.iter().map(|(name, make)| (*name, run(n, &root.join(name), make))).collect();
    std::fs::remove_dir_all(&root).unwrap();

    println!("{n} records, times in ms");
    println!("{:28}{}", "", found.iter().map(|(name, _)| format!("{name:>18}")).collect::<String>());
    let (_, (plain, bytes)) = &found[0];
    let mut lost = 0;
    for (i, row) in ROWS.iter().enumerate() {
        let cells = found.iter().enumerate().map(|(at, (name, (times, _)))| {
            let faster = plain[i] / times[i];
            lost += usize::from(faster < 1.0 && !name.starts_with("plain"));
            format!("{:>18}", if at == 0 { format!("{:.2}", times[i]) } else { format!("{:.2} ({faster:.1}x)", times[i]) })
        });
        println!("{row:28}{}", cells.collect::<String>());
    }
    // What a Postgres keeps is not in the folder.
    let sizes = found.iter().filter(|(name, _)| !name.contains("ostg"));
    let sizes = sizes.map(|(_, (_, mb))| format!("{:>18}", format!("{mb:.1} ({:.1}x)", bytes / mb)));
    println!("{:28}{}", "size in MB", sizes.collect::<String>());
    let of_penlog = found.iter().filter(|(name, _)| !name.starts_with("plain")).count();
    println!("PenLog is slower than the first in {lost} of {} rows", ROWS.len() * of_penlog);
}
