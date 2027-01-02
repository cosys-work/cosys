# PenLog in Rust

The crate `cosys-penlog` opens the files that `@cosys/penlog` writes, and the two take the same steps to the same answers. A phone in TypeScript and a
desktop in Rust can share one mailbox. Every `Log` in Rust is a sealed one.

```toml
[dependencies]
cosys-penlog = { version = "0.5", features = ["sqlcipher"] }
```

| Feature     | What it adds                                                          |
| ----------- | --------------------------------------------------------------------- |
| `sqlcipher` | SQLite with encrypted files, and `Log::in_folder`. Without it, your build chooses a SQLite. |
| `rocksdb`   | `RocksEngine::in_folder`, encrypted. One process at a time.           |
| `postgres`  | `PgEngine`, a Postgres on the same computer, encrypted.               |
| `typeql`    | `Facts`, questions in TypeQL over a log, without TypeDB.              |

## A first log

```rust
use cosys_penlog::*;
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Serialize, Deserialize)]
struct Reading {
    degrees: f64,
    place: String,
}

let ana = MemorySigner::from_secret([7; 32]); // from the system's keystore in a real program
let me: String = ana.author().iter().map(|b| format!("{b:02x}")).collect(); // an author is a public key in hex
let may_write = move |r: &Record| if r.author == me { Verdict::Yes } else { Verdict::No("not on the roll".into()) };
let log = Log::open(Parts {
    engine: Box::new(MemoryEngine::default()),
    vault: Box::new(MemoryVault::default()),
    door: Box::new(Kinds::new([RecordKind::of::<Reading>("reading@1")?], may_write)?),
    signer: Some(Box::new(ana)),
    interest: None,
})?;
// With the feature `sqlcipher`, `Log::in_folder(path, &key, door, signer)` keeps all of it in encrypted files.

let draft = |stamp, refs, degrees| Draft {
    concept: "reading@1".into(),
    entity: "sensor:1".into(),
    stamp,
    refs,
    body: json!({ "degrees": degrees, "place": "roof" }),
};
let first = log.append(&[draft(1, vec![], 20.5)])?;
// A change is a new record that says which one it takes the place of.
let replaces = vec![Relation { role: "supersedes".into(), target: first[0].clone() }];
log.append(&[draft(2, replaces, 22.0)])?;

let latest = log.heads("reading@1", "sensor:1")?;
assert_eq!(latest.rows[0].record.body["degrees"], 22.0);

log.redact(&first, 3)?; // its key is destroyed, here and wherever the log is pulled
assert_eq!(log.scan(&Scan::default())?.len(), 3); // both readings, one of them closed, and the record that closed it
```

## The same things under their names in Rust

| In TypeScript                          | In Rust                                                                          |
| -------------------------------------- | -------------------------------------------------------------------------------- |
| `kind(name, { body, samples })`        | `RecordKind::of::<T>(name)?`, or `checked` with a rule                           |
| `plain`, `agentic`, `delete`, `withDiffs` | `plain()`, `agentic()`, `deletable()`, `with_diffs()?`                         |
| `archetype: product({ .. })`           | `.archetype(Shape::product([..])?)`                                              |
| `kindsOf(kinds)` and `door`            | `Kinds::new(kinds, may_write)?`, a `Door`                                        |
| `openFolder(path, { .. })`             | `Log::in_folder(path, &key, door, Some(signer))`                                 |
| `records(log, K).latest`, `history`    | `log.heads(concept, entity)`, `log.scan`                                         |
| `latest(entity, { asOf })`             | `log.heads_as_of(concept, entity, stamp)`                                        |
| `latestSince(point)`                   | `log.latest_since(at, concept)`, and `log.last()` for the point                  |
| `records(log, K).value`                | `log.value(concept, entity)`                                                     |
| `diffRecords`                          | `diff_of` makes one, and every read gives it whole                               |
| `log.pull(other.served(), place)`      | `log.pull(&other.served(), place.as_ref())`                                      |
| `log.keys`, `accept`                   | the same                                                                         |
| `log.move(ids, { stamp, to })`         | `log.move_to(&ids, stamp, Some(to))`                                             |
| `log.redact(ids, { stamp })`           | `log.redact(&ids, stamp)`                                                        |
| `log.sync(mailbox, reached)`           | `log.sync(&mailbox, reached.as_ref())`, over `Couch` or `S3`                     |
| `{ secret, members }` of a `Mailbox`   | `Mailbox::of_device(&keeper, Device::new(secret, members))`                      |
| `StolenKeys`, `reportOf`, `signedBy`   | `StolenKeys` with `Kinds::with_stolen`, `report_of`, `log.signed_by`             |
| `log.backUp`, `restore`, `check`       | `log.back_up(&backup, at)`, `log.restore(&backup, None)`, `backup.check(None)`   |
| `receiptOf`                            | `receipt_of`                                                                     |
| `buckets`, `windows`, `nearest`, `slice` | `Columns` with `series`, `vectors` and `arrays`                                |
| `LogGraph`                             | `Graph::of(&log)`                                                                |
| `paths`, `readAs`                      | `semiring::paths`, and a `Semiring` of your own                                  |
| `VersionedTables`                      | `VersionedTables::open(path, &key, tables)`, `follow`, `ask`                     |
| `log.warm()`                           | `log.warm()`, until it gives `false`                                             |

## Rules that are Rust's own

- A kind is a type that serde reads. A field that the type does not know is refused, and serde alone would have dropped it without a word.
- A Rust type does not describe itself, so `Kinds::changed(&saved)` compares samples alone. Give one for each field and rule.
- `heads` gives `rows`, each with a `record` and its `content`. Look at `content`: only `Content::Open` has an entity and a body.
- Do not call the log from a thread that paints a screen. A read can wait for a write.
- `log.set_memory(bytes)` bounds the tiles kept between calls, 256 MB at first. Call it with 0 when the system is short of memory.
- A store made from the log, such as the SQLite a screen reads, is a `Projection`. Call `log.follow` at the start and after every write.
- An error from `Choice::name()` does not mean that no store was chosen. Show it, and do not open the first store in its place.

More: [the crate's README](https://github.com/cosys-work/cosys/blob/main/crates/cosys-penlog/README.md), [In Rust](https://github.com/cosys-work/cosys/blob/main/packages/penlog/README.md#in-rust), [docs.rs](https://docs.rs/cosys-penlog).
