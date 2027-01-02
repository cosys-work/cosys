//! What a table of versions costs and saves beside the index, over a sealed log in encrypted SQLite.
//!
//!     cargo run --release --features sqlcipher --example by_version -- 100000 5 [folder]

use std::path::{Path, PathBuf};
use std::time::Instant;

use cosys_penlog::*;
use serde_json::json;

struct Anything;
impl Door for Anything {
    fn may_write(&self, _: &Record) -> Verdict {
        Verdict::Yes
    }
    fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
        Ok(content)
    }
}

fn ms(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1e3
}
fn once<T>(what: &str, work: impl FnOnce() -> T) -> T {
    let start = Instant::now();
    let out = work();
    println!("{what:<66}{:>10.2} ms", ms(start));
    out
}
/// The median and the slowest of `times`, each asked about something else.
fn each(what: &str, times: usize, mut work: impl FnMut(usize) -> usize) {
    let mut all = Vec::new();
    let mut found = 0;
    for n in 0..times {
        let start = Instant::now();
        found += work(n);
        all.push(ms(start));
    }
    all.sort_by(f64::total_cmp);
    println!("{what:<66}{:>10.3} ms{:>10.3} at most, {found} found", all[times / 2], all[times - 1]);
}
fn size(path: &Path) -> f64 {
    ["", "-wal"].iter().filter_map(|x| std::fs::metadata(format!("{}{x}", path.display())).ok()).map(|x| x.len() as f64).sum::<f64>() / 1e6
}

fn main() {
    let mut args = std::env::args().skip(1);
    let mut number = || args.next().and_then(|n| n.parse::<usize>().ok()).expect("how many records, and how many versions of each entity");
    let (n, versions) = (number(), number());
    let folder = args.next().map_or_else(|| tempfile::tempdir().unwrap(), |x| tempfile::tempdir_in(x).unwrap());
    let file = |name: &str| -> PathBuf { folder.path().join(name) };
    let keys = [Key::from_bytes([1; 32]), Key::from_bytes([2; 32]), Key::from_bytes([3; 32])];
    let open_log = || {
        let vault = SqlVault::open(&file("vault.db"), &keys[1]).unwrap();
        let index = vault.index().unwrap();
        let signer: Box<dyn Signer + Send + Sync> = Box::new(MemorySigner::from_secret([7; 32]));
        let parts = Parts {
            engine: Box::new(SqlEngine::open(&file("log.db"), &keys[0]).unwrap()),
            vault: Box::new(vault),
            door: Box::new(Anything),
            signer: Some(signer),
            interest: None,
        };
        Log::open_with(parts, Box::new(index)).unwrap()
    };
    let open_tables = || {
        let columns = json!({
            "patient": { "path": "patient", "type": "text" }, "ward": { "path": "ward", "type": "text" },
            "state": { "path": "state", "type": "text" }, "began": { "path": "began", "type": "int" }, "note": { "path": "note", "type": "text" },
        });
        let view = View::from_json(&json!({ "concept": "visit@1", "columns": columns })).unwrap();
        let table = VersionedTable::new("visit", view).unwrap().found_by(&["ward", "state"]).unwrap();
        VersionedTables::open(&file("tables.db"), &keys[2], vec![table]).unwrap()
    };
    let entities = n / versions;
    // No two versions of one entity in a write: they would replace the same one, and both would be the latest.
    let at_once = entities.min(500);
    let mut last: Vec<Option<String>> = vec![None; entities];
    let visit = |i: usize, old: &Option<String>| {
        let entity = i % entities;
        let state = if i / entities + 1 == versions && entity / 40 % 20 != 0 { "ended" } else { "open" };
        Draft {
            concept: "visit@1".into(),
            stamp: i as i64 * 1000,
            entity: format!("visit:{entity}"),
            refs: old.iter().map(|x| ("supersedes", x.as_str()).into()).collect(),
            body: json!({ "patient": format!("p:{}", entity / 3), "ward": format!("w{}", entity % 40), "state": state, "began": entity, "note": "words of a note that is of an ordinary length" }),
        }
    };
    let log = open_log();
    once(&format!("Saving {n} records, {versions} versions of each entity, {at_once} at a time"), || {
        for start in (0..n).step_by(at_once) {
            let some: Vec<usize> = (start..n.min(start + at_once)).collect();
            let drafts: Vec<Draft> = some.iter().map(|&i| visit(i, &last[i % entities])).collect();
            for (i, id) in some.iter().zip(log.append(&drafts).unwrap()) {
                last[i % entities] = Some(id);
            }
        }
    });
    once("Closing the log, so that the index is on disk", || drop(log));
    let log = open_log();
    let mut tables = open_tables();
    once("Making the table from the log", || tables.follow(&log).unwrap());
    println!("{:<66}{:>10.1} MB", "The log", size(&file("log.db")));
    println!("{:<66}{:>10.1} MB", "The vault, with the index", size(&file("vault.db")));
    println!("{:<66}{:>10.1} MB", "The table", size(&file("tables.db")));

    let of = |k: usize| format!("visit:{}", k * 7919 % entities);
    each("The latest of one visit, by the index", 200, |k| log.heads("visit@1", &of(k)).unwrap().rows.len());
    each("The same, by the table", 200, |k| tables.ask("select * from visit where entity = ?1", &[json!(of(k))]).unwrap().len());
    let about = |k: usize| Scan { concepts: Some(vec!["visit@1".into()]), entities: Some(vec![of(k)]), ..Scan::default() };
    each("Every version of one visit, by the index", 200, |k| log.scan(&about(k)).unwrap().len());
    each("The same, by the table", 200, |k| tables.ask("select * from visit_versions where entity = ?1", &[json!(of(k))]).unwrap().len());
    let ward = |k: usize| format!("w{}", k % 40);
    let everything = Scan { concepts: Some(vec!["visit@1".into()]), ..Scan::default() };
    let latest = |rows: Vec<Row>| -> Vec<Record> {
        let gone: std::collections::HashSet<String> = rows.iter().flat_map(|x| &x.record.refs).map(|x| x.target.clone()).collect();
        rows.into_iter().map(|x| x.record).filter(|x| !gone.contains(&x.id)).collect()
    };
    each("The open visits of a ward, by reading the log", 5, |k| {
        latest(log.scan(&everything).unwrap()).iter().filter(|x| x.body["ward"] == ward(k).as_str() && x.body["state"] == "open").count()
    });
    each("The same, by the table", 200, |k| tables.ask("select * from visit where ward = ?1 and state = 'open'", &[json!(ward(k))]).unwrap().len());
    each("Open visits counted by ward, by the table", 20, |_| {
        tables.ask("select ward, count(*) from visit where state = 'open' group by ward", &[]).unwrap().len()
    });
    each("Open visits of a ward at an earlier time, by the table", 20, |k| {
        let then = "select * from visit_versions where ward = ?1 and state = 'open' and stamp <= ?2 and (replaced_at is null or replaced_at > ?2)";
        tables.ask(then, &[json!(ward(k)), json!(n as i64 * 500)]).unwrap().len()
    });

    let mut save = |k: usize| {
        let entity = k * 7919 % entities;
        last[entity] = Some(log.append(&[visit(n + entity, &last[entity])]).unwrap().remove(0));
        1
    };
    each("Saving one version", 100, &mut save);
    each("Saving one version, and the table following", 100, |k| {
        save(k + 100);
        tables.follow(&log).unwrap();
        1
    });
    drop(tables);
    let mut tables = once("Opening the table again", open_tables);
    once("Following with nothing new", || tables.follow(&log).unwrap());
    let ids: Vec<String> = last.iter().flatten().take(1).cloned().collect();
    once("Redacting one", || log.redact(&ids, 1 << 40).unwrap());
    once("The table forgetting it", || tables.follow(&log).unwrap());
}
