//! What the latest version costs as a record's history grows. From the crate's folder:
//!
//! ```sh
//! cargo run --release --example one_history --features sqlcipher -- /a/folder/on/the/disk
//! ```
//!
//! One entity gets 100, 1,000 and 10,000 versions, each of which replaces the one before. `latest` is `Log::heads`. The other
//! `latest half way` is what was the latest when half of them had come, in a log that was opened again. The other
//! column reads every version and leaves out the replaced, which is what it took before the index kept the latest.

use std::path::PathBuf;
use std::time::Instant;

use cosys_penlog::*;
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

/// The median of 21 in milliseconds.
fn median(mut work: impl FnMut()) -> f64 {
    let mut all: Vec<f64> = (0..21)
        .map(|_| {
            let start = Instant::now();
            work();
            start.elapsed().as_secs_f64() * 1e3
        })
        .collect();
    all.sort_by(f64::total_cmp);
    all[10]
}

fn main() {
    let root = PathBuf::from(std::env::args().nth(1).expect("a folder on the disk to measure, which is made and must not be there"));
    std::fs::create_dir(&root).expect("a folder that is not there yet");
    println!("{:>10}{:>14}{:>16}{:>20}{:>22}{:>18}", "versions", "latest, ms", "all read, ms", "save the next, ms", "latest, opened again", "latest half way");
    for n in [100, 1_000, 10_000] {
        let at = root.join(n.to_string());
        let open = || Log::in_folder(&at, &Key::from_bytes([1; 32]), Box::new(Any), Some(Box::new(MemorySigner::from_secret([7; 32])))).unwrap();
        let log = open();
        let mut last: Option<String> = None;
        let mut next = |log: &Log| {
            let refs = last.iter().map(|id| ("supersedes", id.as_str()).into()).collect();
            let draft = Draft { concept: "setting@1".into(), stamp: 1, entity: "a".into(), refs, body: json!({ "words": "of an ordinary length" }) };
            last = Some(log.append(&[draft]).unwrap().remove(0));
        };
        (0..n / 2).for_each(|_| next(&log));
        let half = log.point().unwrap();
        (n / 2..n).for_each(|_| next(&log));
        let latest = median(|| assert_eq!(log.heads("setting@1", "a").unwrap().rows.len(), 1));
        let about = Scan { concepts: Some(vec!["setting@1".into()]), entities: Some(vec!["a".into()]), ..Scan::default() };
        let all = median(|| assert_eq!(log.scan(&about).unwrap().len(), n));
        let save = median(|| next(&log));
        drop(log);
        let again = median(|| assert_eq!(open().heads("setting@1", "a").unwrap().rows.len(), 1));
        let log = open();
        let past = median(|| assert_eq!(log.as_of(half.as_deref()).unwrap().heads("setting@1", "a").unwrap().rows.len(), 1));
        println!("{n:>10}{latest:>14.2}{all:>16.2}{save:>20.2}{again:>22.2}{past:>18.2}");
    }
    std::fs::remove_dir_all(&root).unwrap();
}
