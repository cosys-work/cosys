//! PenLog in Rust. Records are sealed under a key of their own, signed as
//! deterministic CBOR, named by the hash of what was signed, and carried in tiles. [`Log`] judges, seals and
//! keeps them, over SQLite, or over RocksDB with the `rocksdb` feature.
//!
//! `@cosys/penlog` is the other implementation. Both take and refuse the records of
//! `packages/penlog/vectors/signed.json` alike, so a log written by one is read by the other. And two devices that
//! take the steps of `packages/penlog/vectors/bisim.json` show the same on both after every step (`tests/bisim.rs`).
//!
//! ```
//! use cosys_penlog::{open, seal, check, Draft, Key, MemorySigner};
//!
//! let ana = MemorySigner::from_secret([7; 32]);
//! let key = Key::random().unwrap();
//! let draft = Draft {
//!     concept: "note@1".into(),
//!     stamp: 1,
//!     entity: "thing:1".into(),
//!     refs: vec![],
//!     body: serde_json::json!({ "text": "a note" }),
//! };
//! let record = seal(&draft, &ana, &key).unwrap();
//! assert_eq!(record.entity, ""); // what it is about is sealed too
//! assert!(check(&record).is_ok()); // anyone can check it, with no key
//! assert_eq!(open(&record, &key).unwrap().entity, "thing:1");
//! ```
//!
//! A log does that and more, once an app says what its records hold and who may write them:
//!
//! ```
//! use cosys_penlog::*;
//!
//! struct Notes;
//! impl Door for Notes {
//!     fn may_write(&self, record: &Record) -> Verdict {
//!         if record.concept == "note@1" || record.concept == KEY_MOVE {
//!             Verdict::Yes
//!         } else {
//!             Verdict::No("this log holds notes".into())
//!         }
//!     }
//!     fn content(&self, _concept: &str, content: Opened) -> Result<Opened, String> {
//!         let text = content.body["text"].as_str().ok_or("a note has text")?;
//!         Ok(Opened { body: serde_json::json!({ "text": text }), ..content }) // and nothing else
//!     }
//! }
//!
//! let log = Log::open(Parts {
//!     engine: Box::new(MemoryEngine::default()),
//!     vault: Box::new(MemoryVault::default()),
//!     door: Box::new(Notes),
//!     signer: Some(Box::new(MemorySigner::from_secret([7; 32]))),
//!     interest: None,
//! })?;
//! let note = Draft {
//!     concept: "note@1".into(),
//!     stamp: 1,
//!     entity: "thing:1".into(),
//!     refs: vec![],
//!     body: serde_json::json!({ "text": "a note" }),
//! };
//! let ids = log.append(&[note])?;
//! assert_eq!(log.heads("note@1", "thing:1")?.rows.len(), 1);
//! log.redact(&ids, 2)?; // its key is destroyed, here and wherever the log is pulled
//! assert!(log.heads("note@1", "thing:1")?.rows.is_empty());
//! # Ok::<(), LogError>(())
//! ```

#![forbid(unsafe_code)]
// `of_any_kind!` converts every kind of number to `f64`, and one of them is.
#![allow(clippy::useless_conversion)]

pub mod arrays;
mod archetype;
mod bits;
mod choice;
mod columns;
mod content;
mod couch;
mod diff;
mod disk;
mod engine;
mod frames;
mod graph;
mod index;
mod interest;
mod json;
mod kinds;
mod large_sets;
mod log;
mod backup;
mod mailbox;
mod members;
#[cfg(feature = "postgres")]
mod pg;
mod record;
mod remote;
#[cfg(feature = "rocksdb")]
mod rocks;
mod s3;
mod sealed;
mod seals;
pub mod semiring;
pub mod series;
mod signed;
mod sql;
mod receipts;
mod ring;
mod stolen;
mod store;
mod tile;
#[cfg(feature = "typeql")]
mod typeql;
mod vault;
pub mod vectors;
mod versions;
mod views;
mod words;

pub use archetype::{Archetype, Product, Shape};
pub use choice::{copy_store, Choice};
pub use columns::{Among, Cells, Columns, Reading};
pub use couch::{Couch, Http};
pub use diff::{diff_of, is_diff, with_diff, NotADiff, WHOLE_OF, WHOLE_VERSION};
pub use disk::Encrypted;
pub use engine::{Engine, EngineError, Entry, MemoryEngine};
pub use frames::Frames;
pub use graph::{Graph, Way};
pub use index::{About, Arrival, Index, MemoryIndex, SqlIndex};
pub use interest::{covers, Interest, Lack};
pub use json::canonical_json;
pub use kinds::{Kinds, RecordKind};
pub use large_sets::{
    difference_of_large_sets, order_of_large_sets, LargeSet, LargeSetDifference, LargeSetHead, LargeSetRange, LargeSetSource, Order,
};
pub use log::{
    Accepted, Change, Content, Door, Folded, Heads, Latest, Log, LogError, Moved, Parts, Past, Place, Progress, Projection, Pulled, Row, Scan, Served, Verdict, Verified,
    MADE_FROM,
};
pub use backup::{BackedUp, Backup, Checked, Folder, Restored, BACKUP_DAYS};
pub use receipts::{erasure_receipt, receipt_of, Erasure, ANSWERS, ERASED, ERASURE_RECEIPT, REMAINS};
pub use mailbox::{Keeper, Mailbox, MemoryKeeper, Reached, Synced};
#[cfg(feature = "postgres")]
/// Where a Postgres is, read from its address.
pub use postgres::Config as PgConfig;
#[cfg(feature = "postgres")]
pub use pg::{Pg, PgEngine};
pub use members::{Changes, Epoch, Groups, ADDS, EPOCH, KNOWS, MANAGES, MEMBERSHIP, REMOVES};
pub use record::{Record, Relation};
pub use remote::{MemoryRemote, Remote, Source, Tail, Takes};
#[cfg(feature = "rocksdb")]
pub use rocks::{Rocks, RocksEngine};
pub use s3::S3;
pub use sealed::{open, read_open, seal, sign_open, Draft, Error, Key, Opened, INVALID, MOVED, REDACTED, SEALED};
pub use seals::{
    LeftOut, NewSeal, Quorum, QuorumError, Said, SealedList, Seals, Stamps, Witnesses, AGREES, COUNTS, EXTENDS, OF, REFUSES, SAW, SEAL, STAMP,
};
pub use signed::{
    check, move_key, sign_commitment, verify_zip215, KeyMove, Kind, MemorySigner, Refusal, Signer, ATTEST, COMMITMENT, KEY_MOVE,
    SIGNATURE,
};
pub use sql::{SqlEngine, SqlVault};
pub use ring::{devices_of, Device, Standing};
#[doc(hidden)]
pub use ring::{read_hand_over, write_hand_over, HandOver};
pub use stolen::{report_of, Settled, StolenKeys, STOLEN, STOLEN_KEY};
pub use tile::{Tile, TileError};
#[cfg(feature = "typeql")]
pub use typeql::{Answer, Facts, Term, TypeqlError, Types, Value};
pub use vault::{Keys, MemoryVault, Vault, VaultError};
pub use versions::{VersionedTable, VersionedTables};
pub use views::View;
pub use words::{parse_words, Found, Words};

/// The examples in the README are run with those here.
#[cfg(doctest)]
#[doc = include_str!("../README.md")]
pub struct Readme;
