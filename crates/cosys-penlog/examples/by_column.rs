//! How long reads by column take over a sealed log in encrypted SQLite.
//!
//!     cargo run --release --features sqlcipher --example by_column

use std::time::Instant;

use cosys_penlog::arrays::{slice, Grid};
use cosys_penlog::series::{windows, Every, Series};
use cosys_penlog::vectors::{nearest, Metric, Near};
use cosys_penlog::*;
use serde_json::{json, Value};

struct Anything;
impl Door for Anything {
    fn may_write(&self, _: &Record) -> Verdict {
        Verdict::Yes
    }
    fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
        Ok(content)
    }
}

fn timed<T>(what: &str, work: impl FnOnce() -> T) -> T {
    let start = Instant::now();
    let out = work();
    println!("{what:<64}{:>10.2} ms", start.elapsed().as_secs_f64() * 1e3);
    out
}

fn main() {
    let folder = tempfile::tempdir().unwrap();
    let signer: Box<dyn Signer + Send + Sync> = Box::new(MemorySigner::from_secret([7; 32]));
    let log = Log::open(Parts {
        engine: Box::new(SqlEngine::open(&folder.path().join("log.db"), &Key::random().unwrap()).unwrap()),
        vault: Box::new(SqlVault::open(&folder.path().join("vault.db"), &Key::random().unwrap()).unwrap()),
        door: Box::new(Anything),
        signer: Some(signer),
        interest: None,
    })
    .unwrap();
    let mut seed = 1u64;
    let mut next = || {
        seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        f64::from(((seed >> 33) as f32 / (1u64 << 31) as f32) * 2.0 - 1.0)
    };
    let write = |concept: &str, bodies: Vec<Value>| {
        let draft = |(at, body)| Draft { concept: concept.into(), stamp: at as i64 * 1000, entity: "e".into(), refs: vec![], body };
        let drafts: Vec<Draft> = bodies.into_iter().enumerate().map(draft).collect();
        drafts.chunks(500).for_each(|some| _ = log.append(some).unwrap());
    };
    write("vector@1", (0..4000).map(|_| json!({ "v": (0..384).map(|_| next()).collect::<Vec<_>>() })).collect());
    write("signal@1", (0..1000).map(|_| json!({ "v": (0..1000).map(|_| (next() * 1e4).round() / 8.0).collect::<Vec<_>>(), "step": 1 })).collect());
    write("tile@1", (0..64).map(|i| json!({ "y": i / 8 * 128, "x": i % 8 * 128, "v": (0..16384).map(|_| (next() * 127.0 + 127.0).round()).collect::<Vec<_>>() })).collect());

    let mut columns = Columns::new(&["vector@1", "signal@1", "tile@1"]);
    timed("Opening it all: 4,000 vectors, a million numbers, 64 tiles", || columns.follow(&log).unwrap());
    timed("Following with nothing new", || columns.follow(&log).unwrap());
    println!("{:<64}{:>10.2} MB", "The numbers in memory", columns.bytes() as f64 / 1e6);
    let to: Vec<f64> = (0..384).map(|_| next()).collect();
    let near = Near { concept: "vector@1", path: "v", to: &to, metric: Metric::L2 };
    for what in ["The ten nearest of 4,000 vectors of 384", "again"] {
        timed(what, || nearest(&columns, near, 10, &Among::default()));
    }
    timed("The same by cosine, the first time", || nearest(&columns, Near { metric: Metric::Cosine, ..near }, 10, &Among::default()));
    timed("A thousand windows with a median over a million numbers", || {
        windows(&columns, &Series::stretches("signal@1", "v", "step"), &Among::default(), Every::new(1000.0), &[50.0])
    });
    timed("One window of them", || {
        let f = Among { from: Some(5e5), to: Some(501_000.0), ..Among::default() };
        windows(&columns, &Series::stretches("signal@1", "v", "step"), &f, Every::new(1000.0), &[50.0])
    });
    let grid = Grid { concept: "tile@1".into(), axes: vec![("y".into(), 128), ("x".into(), 128)], cells: "v".into() };
    timed("A slice of 512 by 512 out of 1,024 by 1,024", || slice(&columns, &grid, &[100..612, 100..612], &Among::default()));
}
