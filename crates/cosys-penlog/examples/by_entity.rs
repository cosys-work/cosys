//! What a question about some of the records costs when many others are held, in memory by column.
//!
//!     cargo run --release --example by_entity -- 100000

use std::time::Instant;

use cosys_penlog::series::{buckets, points, Every, Series};
use cosys_penlog::*;
use serde_json::json;

/// The median of 21, in milliseconds.
fn median(what: &str, mut work: impl FnMut() -> usize) {
    let mut all: Vec<f64> = (0..21)
        .map(|_| {
            let start = Instant::now();
            assert!(work() > 0);
            start.elapsed().as_secs_f64() * 1e3
        })
        .collect();
    all.sort_by(f64::total_cmp);
    println!("{what:<52}{:>10.4} ms", all[10]);
}

/// What this program has in memory, in MB.
fn memory() -> f64 {
    let status = std::fs::read_to_string("/proc/self/statm").unwrap_or_default();
    status.split(' ').nth(1).and_then(|x| x.parse::<f64>().ok()).unwrap_or(0.0) * 4096.0 / 1e6
}

fn main() {
    let n: usize = std::env::args().nth(1).and_then(|n| n.parse().ok()).expect("how many records");
    let before = memory();
    let mut columns = Columns::new(&["reading@1"]);
    let start = Instant::now();
    for i in 0..n {
        // One in fifty corrects an earlier one.
        let refs = if i % 50 == 49 { vec![("supersedes", format!("{:064x}", i - 40).as_str()).into()] } else { vec![] };
        let body = json!({ "value": (i * 7919) % 140 + 60, "place": if i % 2 == 0 { "roof" } else { "cellar" }, "note": "words of a note that is of an ordinary length" });
        let record = Record { id: format!("{i:064x}"), concept: "reading@1".into(), author: "a".repeat(64), stamp: i as i64 * 1000, entity: format!("e{}", i % (n / 25)), refs, body };
        columns.add(&record, true);
    }
    println!("{:<52}{:>10.1} ms", "taking them in", start.elapsed().as_secs_f64() * 1e3);
    println!("{:<52}{:>10.1} MB", "memory", memory() - before);
    let values = Series::numbers("reading@1", "value");
    let one = Among { entities: Some(vec!["e7".into()]), ..Among::default() };
    let now = Among { current: true, ..Among::default() };
    let late = Among { from: Some((n - 100) as f64 * 1000.0), ..Among::default() };
    median("points of one entity", || points(&columns, &values, &one).value.len());
    median("the same, without what was corrected", || points(&columns, &values, &Among { current: true, ..one.clone() }).value.len());
    median("the last hundred", || points(&columns, &values, &late).value.len());
    median("buckets of all", || buckets(&columns, &values, &Among::default(), Every::new(3_600_000.0)).value.len());
    median("buckets of all, without what was corrected", || buckets(&columns, &values, &now, Every::new(3_600_000.0)).value.len());
}
