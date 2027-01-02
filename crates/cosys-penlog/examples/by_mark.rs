//! What each mark on a kind costs, over a log in encrypted SQLite: encrypted, as when nothing is said; `plain`; and `agentic`.
//!
//!     cargo run --release --features sqlcipher --example by_mark -- 30000 [folder]

use std::path::Path;
use std::time::Instant;

use cosys_penlog::*;
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Serialize, Deserialize)]
struct Note {
    title: String,
    text: String,
}

fn ms(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1e3
}
fn size(path: &Path) -> f64 {
    ["", "-wal"].iter().filter_map(|x| std::fs::metadata(format!("{}{x}", path.display())).ok()).map(|x| x.len() as f64).sum::<f64>() / 1e6
}

fn main() {
    let mut args = std::env::args().skip(1);
    let n: usize = args.next().and_then(|n| n.parse().ok()).expect("how many records");
    let place = args.next();
    println!("{n} records, 5 of each entity, 500 at a time. Times in ms, sizes in MB.");
    println!("{:<20}{:>9}{:>9}{:>9}{:>9}{:>11}{:>11}{:>9}{:>9}{:>12}", "", "save", "log", "vault", "open", "first all", "all again", "one", "save 1", "redact 1");
    for (name, plain, agentic) in [("encrypted", false, false), ("encrypted agentic", false, true), ("plain", true, false), ("plain agentic", true, true)] {
        let folder = place.as_ref().map_or_else(|| tempfile::tempdir().unwrap(), |x| tempfile::tempdir_in(x).unwrap());
        let open_log = || {
            let mut kind = RecordKind::of::<Note>("note@1").unwrap();
            if plain {
                kind = kind.plain();
            }
            if agentic {
                kind = kind.agentic();
            }
            let vault = SqlVault::open(&folder.path().join("vault.db"), &Key::from_bytes([2; 32])).unwrap();
            let index = vault.index().unwrap();
            let parts = Parts {
                engine: Box::new(SqlEngine::open(&folder.path().join("log.db"), &Key::from_bytes([1; 32])).unwrap()),
                vault: Box::new(vault),
                door: Box::new(Kinds::new([kind], |_| Verdict::Yes).unwrap()),
                signer: Some(Box::new(MemorySigner::from_secret([7; 32])) as Box<dyn Signer + Send + Sync>),
                interest: None,
            };
            Log::open_with(parts, Box::new(index)).unwrap()
        };
        let text = "An ordinary note of some length, as a person would write it down after a long meeting, with a few things to do and who does them. ".repeat(3);
        let draft = |i: usize| Draft {
            concept: "note@1".into(),
            stamp: i as i64,
            entity: format!("note:{}", i % (n / 5)),
            refs: vec![],
            body: json!({ "title": format!("Note {i}"), "text": text }),
        };
        let log = open_log();
        let start = Instant::now();
        let mut last = String::new();
        for from in (0..n).step_by(500) {
            last = log.append(&(from..n.min(from + 500)).map(draft).collect::<Vec<_>>()).unwrap().pop().unwrap();
        }
        let save = ms(start);
        drop(log);
        let sizes = [size(&folder.path().join("log.db")), size(&folder.path().join("vault.db"))];
        let start = Instant::now();
        let log = open_log();
        let open = ms(start);
        let all = Scan { concepts: Some(vec!["note@1".into()]), ..Scan::default() };
        let read = |scan: &Scan, many: usize| {
            let start = Instant::now();
            assert_eq!(log.scan(scan).unwrap().len(), many);
            ms(start)
        };
        let (first, again) = (read(&all, n), read(&all, n));
        let middle = |mut times: Vec<f64>| {
            times.sort_by(f64::total_cmp);
            times[times.len() / 2]
        };
        let one = middle((0..200).map(|k| read(&Scan { entities: Some(vec![format!("note:{}", k * 7919 % (n / 5))]), ..all.clone() }, 5)).collect());
        let save_one = middle(
            (0..100)
                .map(|k| {
                    let start = Instant::now();
                    log.append(&[draft(n + k)]).unwrap();
                    ms(start)
                })
                .collect(),
        );
        let start = Instant::now();
        let redacted = match log.redact(&[last], 1 << 40) {
            Ok(_) => format!("{:.2}", ms(start)),
            Err(why) => {
                println!("    {why}");
                "refused".into()
            }
        };
        println!("{name:<20}{save:>9.0}{:>9.1}{:>9.1}{open:>9.1}{first:>11.1}{again:>11.1}{one:>9.3}{save_one:>9.2}{redacted:>12}", sizes[0], sizes[1]);
    }
}
