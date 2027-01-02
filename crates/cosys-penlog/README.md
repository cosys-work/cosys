# cosys-penlog

PenLog is an append-only database. A record is signed by its author, encrypted under a key of its own, and added once. Two logs merge by set union, in any order and as often as you like. To redact a record, its owner signs a record that gives the key to nobody, and every device that receives it destroys the key.

This crate reads and writes the same files as [`@cosys/penlog`](https://www.npmjs.com/package/@cosys/penlog), and both are held to the same test vectors. They are also held to one bisimulation: two devices take the same steps on each, and must show the same after every step (`tests/bisim.rs`).

## Install

```toml
[dependencies]
cosys-penlog = { version = "0.5", features = ["sqlcipher"] }
```

## A first log

Say what a record holds with a type of your own, and who may write with a function. The log does the rest.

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
# Ok::<(), Box<dyn std::error::Error>>(())
```

Another device takes the records with `log.pull(&other.served(), None)`, and reads them once `log.accept` has their keys from `other.keys(&ids)`. One person's devices do both with `log.sync`.

## What is in it

- `Log` has one way in, and a door of yours that judges every record before it is written.
- Every record is encrypted unless its kind says `plain()`, or your `Door` answers `is_plain`. A plain record is signed and anyone who has its tile can read it. It has no key, so it can never be redacted.
- A kind that says `agentic()` has its text cleaned before it is encrypted: characters nobody can see are taken out, and marks that models read as their own are broken with a space. `parse_words` does this for one text.
- `Log::in_folder` opens an encrypted log and its vault of keys in a folder.
- `log.sync` brings one person's devices level through a CouchDB or S3 mailbox that cannot read them.
- `log.heads` gives the latest version of a thing, now or as of an earlier point, without reading the older ones. `log.latest_since` says what changed since a write, for a subscription.
- `Columns` holds what records say in memory, by column. `series`, `vectors` and `arrays` read from it: windows over time, the nearest vectors, a slice of a grid.
- `Graph` answers which records lead to which, and `semiring` says what the ways are worth.
- `log.value` gives what the records of one thing come to, by the `Archetype` of their kind.
- `Backup` keeps copies of a log with its keys, and `receipt_of` answers a request to erase.
- `VersionedTables` keeps a table of versions for each concept, to ask in SQL.
- Several programs may have one sealed log open, on SQLite or Postgres. Each shows what another redacted at its next read.

The index learns of each record as it is saved, so the first question on the device that saved them does not wait for it. A device that has just synced makes its index at the first question, or before that if you call `log.warm()` until it returns `false`.

## Features

| Feature     | What it adds                                                          |
| ----------- | --------------------------------------------------------------------- |
| `sqlcipher` | SQLite with encrypted files. Without it, your build chooses a SQLite. |
| `rocksdb`   | RocksDB, under a layer that leaves only ciphertext on the disk.       |
| `postgres`  | A Postgres on the same computer, under that layer too.                |
| `typeql`    | Questions in TypeQL over a log, without TypeDB.                       |

## From 0.4 to 0.5

A log is stored as before. `Moved` has one more field, `kept`, and `Synced` has `standing`, so code that builds either by hand names them too. `Vault`, `Door` and `Keeper` have new methods with a default. Let a `Vault` of your own answer `note` and `set_note`: opening then reads only what is new.

Update every device before you use `with_diffs`, `StolenKeys` or a key for each device in a log that devices share. A device on 0.4 cannot read a version that holds only what changed, and knows of no report of a stolen key. Two programs on one sealed log both need 0.5.

Small records take less disk: 3,000 saved one at a time take 4.1 MB, where they took 5.6, and the journal beside them 2.5 MB, where it took 8.5, in one run.

## From 0.4.0 to 0.4.1

A pull asks again for a tile it refused, and takes it once your `Door` allows its records, for instance after the app was updated. Up to 0.4.0 a refused tile was not asked for again. A device where that happened takes it by syncing once without its saved `Reached`: `log.sync(&mailbox, None)`. The log is stored as before.

## From 0.3 to 0.4

Update every device before you mark a kind `plain()`. A device on 0.3 refuses a tile that holds a plain record, with everything else in that tile. If that happened, update the device and sync once without its saved `Reached`, as in `log.sync(&mailbox, None)`, and it takes the tile. `@cosys/penlog` reads plain records from 1.2.0. Encrypted records are stored as before.

`LogError` has one more case, `WrittenOpen`, for a redaction or a move of a plain record.

A new device's first sync of 100,000 records through a mailbox goes from 3.2 to 1.8 seconds, in memory on a laptop, medians of 3 runs. A share may now hold up to 4 MB of tiles, where it held 1 MB.

## From 0.3.0 to 0.3.1

If your devices sync through a `Mailbox`, move them to 0.3.1. In 0.1.0 to 0.3.0, a sync that was cut short on one device and a redaction on another could leave a device without a record's key, so the record stayed sealed there with no error. A device where that happened gets the key by syncing once without its saved `Reached`: `log.sync(&mailbox, None)`.

The first read after a sync of 100,000 records goes from 1,343 to 285 ms, on a laptop's disk with SQLite. The log is stored as before.

## From 0.2 to 0.3

If you wrote an `Index` of your own, it has three more methods to answer, and two take a further argument. The log itself is stored as before.

## Before you keep sensitive records in it

A stolen signing key can redact what it owns. Another manager of the group, or a recovery key that is on no device, reports it with `report_of`, and what the key signs later then waits. What it had redacted comes back only from a `Backup`. So begin a person's group with a recovery key on paper, give each device a key of its own, and keep a backup before you keep health or other sensitive records in it.

## The other packages

<!-- cosys-packages:start (edit the root README, then node scripts/check-readmes.mjs --write) -->

| Package               | What it is                                                                                                                                                                                                                                     | JSR                                       | npm                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------- |
| `@cosys/crypto`       | Primitives over `@noble`, pinned to exact versions: hashing, signing, ciphers, key agreement, a PIN verifier, base64 and ULIDs.                                                                                                                | [jsr](https://jsr.io/@cosys/crypto)       | [npm](https://www.npmjs.com/package/@cosys/crypto)       |
| `@cosys/record`       | The substrate of an append-only record: timestamps, references and tombstones, signed rows, the registries of kinds, roles and claims, and views.                                                                                              | [jsr](https://jsr.io/@cosys/record)       | [npm](https://www.npmjs.com/package/@cosys/record)       |
| `@cosys/log`          | A typed logger: a closed code catalogue, primitive fields only, a buffered queue that never blocks, a sink the app supplies, and crash capture.                                                                                                | [jsr](https://jsr.io/@cosys/log)          | [npm](https://www.npmjs.com/package/@cosys/log)          |
| `@cosys/qr`           | A QR code encoder with no dependencies: byte mode at level M, versions 1 to 20. It returns the matrix; drawing is yours.                                                                                                                       | [jsr](https://jsr.io/@cosys/qr)           | [npm](https://www.npmjs.com/package/@cosys/qr)           |
| `@cosys/models`       | Models that run on a person's own device: which files to download, their sizes and digests, and the rules of the download. It names no host, opens no connection and runs no model. | [jsr](https://jsr.io/@cosys/models) | [npm](https://www.npmjs.com/package/@cosys/models) |
| `@cosys/peer`         | Sync between devices: identity, pairing, an encrypted wire, a mailbox for delivery while offline, grants, revocation, and erasure with signed receipts.                                                                                        | [jsr](https://jsr.io/@cosys/peer)         | [npm](https://www.npmjs.com/package/@cosys/peer)         |
| `@cosys/mailbox`      | The server side of that mailbox: signed sign-in, five-minute CouchDB tokens that open one mailbox in one direction, and the directory of signed records. It cannot read the mail. No dependencies.                                             | [jsr](https://jsr.io/@cosys/mailbox)      | [npm](https://www.npmjs.com/package/@cosys/mailbox)      |
| `@cosys/piroh`        | Direct, encrypted connections between two devices in Node.js, Bun and Deno, for `@cosys/peer`: they meet through one relay you name and talk directly when their networks allow it. A native addon, installed for you on the common platforms. | [jsr](https://jsr.io/@cosys/piroh)        | [npm](https://www.npmjs.com/package/@cosys/piroh)        |
| `@cosys/posts`        | Posts, reactions, reshares, votes and views as signed rows addressed to an audience.                                                                                                                                                           | [jsr](https://jsr.io/@cosys/posts)        | [npm](https://www.npmjs.com/package/@cosys/posts)        |
| `@cosys/bridge`       | Connects a foreign protocol to the peer network: an inbox, a codec to signed rows that each name their origin, and an outbox. Runs on a server.                                                                                                | [jsr](https://jsr.io/@cosys/bridge)       | [npm](https://www.npmjs.com/package/@cosys/bridge)       |
| `@cosys/plugins`      | A host for WebAssembly plugins: a module runs only if its SHA-256 is the one its manifest pins and it imports only the host functions its manifest grants, one event at a time.                                                                | [jsr](https://jsr.io/@cosys/plugins)      | [npm](https://www.npmjs.com/package/@cosys/plugins)      |
| `@cosys/patro`        | Bikram Sambat dates with no dependencies: AD to BS and back for BS 1970 to 2090, month and year lengths, the fiscal year, and month names in English and Nepali.                                                                               | [jsr](https://jsr.io/@cosys/patro)        | [npm](https://www.npmjs.com/package/@cosys/patro)        |
| `@cosys/meta`         | An SDK for MACER records: records by level, a log that is only ever appended to, merges, models, views, seals and time, with its laws as seeded property tests. No dependencies.                                                               | [jsr](https://jsr.io/@cosys/meta)         | [npm](https://www.npmjs.com/package/@cosys/meta)         |
| `@cosys/cbor`         | Deterministic CBOR, from CBOR.js carried inside the package under its MIT licence, with types for the part the codecs use.                                                                                                                     | [jsr](https://jsr.io/@cosys/cbor)         | [npm](https://www.npmjs.com/package/@cosys/cbor)         |
| `@cosys/prismql`      | Prisma's operations over append-only records, as typed JSON: each is access-checked, and each says whether its answer is settled or which signed commitment it waits for. For Drizzle, Prisma or any SQL driver. | [jsr](https://jsr.io/@cosys/prismql) | [npm](https://www.npmjs.com/package/@cosys/prismql) |
| `@cosys/penlog`       | An append-only database of signed, encrypted records that syncs without a server that decides. Records can be redacted, answers say whether they can still change, and it runs on SQLite, Postgres, RocksDB or DuckDB. It comes with a tutorial. | [jsr](https://jsr.io/@cosys/penlog) | [npm](https://www.npmjs.com/package/@cosys/penlog) |
| `@cosys/inq`          | InQ, the stable database for app developers, built on PenLog: records are added and never changed, every answer says whether it can still change, and devices that write apart come to agree. It comes with a guide. | [jsr](https://jsr.io/@cosys/inq) | [npm](https://www.npmjs.com/package/@cosys/inq) |
| `@cosys/macer`        | The MACER records in TypeScript: types, CBOR codecs over `@cosys/cbor`, validity checks and JSON.                                                                                                                                              | [jsr](https://jsr.io/@cosys/macer)        | [npm](https://www.npmjs.com/package/@cosys/macer)        |
| `@cosys/func`         | A small functional standard library: `pipe`, `Maybe`, `Result`, `List`, `Task`, monoids and groups, and their laws as code that checks them, with a tutorial. No dependencies.                                                                 | [jsr](https://jsr.io/@cosys/func)         | [npm](https://www.npmjs.com/package/@cosys/func)         |
| `@cosys/graphoidal`   | Graphs, hypergraphs and the categories they generate, on `@cosys/func`: search, shortest paths, topological order, paths and walks, with a tutorial.                                                                                           | [jsr](https://jsr.io/@cosys/graphoidal)   | [npm](https://www.npmjs.com/package/@cosys/graphoidal)   |
| `@cosys/parquet`      | Reads local Parquet files, only the columns and rows you name, through a native addon, installed for you on the common platforms.                                                                                                              | [jsr](https://jsr.io/@cosys/parquet)      | [npm](https://www.npmjs.com/package/@cosys/parquet)      |
| `@cosys/arrow-flight` | Starts an Arrow Flight SQL server on this machine over a folder of Parquet files, behind a token, through a native addon, installed for you on the common platforms.                                                                           | [jsr](https://jsr.io/@cosys/arrow-flight) | [npm](https://www.npmjs.com/package/@cosys/arrow-flight) |
| `@cosys/datafusion`   | SQL and Substrait queries over tables you pass in, run by DataFusion through a native addon, installed for you on the common platforms. Queries only.                                                                                          | [jsr](https://jsr.io/@cosys/datafusion)   | [npm](https://www.npmjs.com/package/@cosys/datafusion)   |

<!-- cosys-packages:end -->

## The other crates

<!-- cosys-crates:start (edit the root README, then node scripts/check-readmes.mjs --write) -->

| Crate | What it is | crates.io |
| --- | --- | --- |
| `piroh` | An iroh endpoint that reaches one relay and the peers it introduces: the direct transport of the peer network. | [crates.io](https://crates.io/crates/piroh) |
| `prelay` | iroh-relay with an access check, so only an application's own builds can use the relay. | [crates.io](https://crates.io/crates/prelay) |
| `cosys-parquet` | The Parquet reader behind `@cosys/parquet`. | [crates.io](https://crates.io/crates/cosys-parquet) |
| `cosys-datafusion` | The Node addon behind `@cosys/datafusion`. | [crates.io](https://crates.io/crates/cosys-datafusion) |
| `cosys-datafusion-core` | What that addon runs: SQL and Substrait plans over tables you pass in. | [crates.io](https://crates.io/crates/cosys-datafusion-core) |
| `cosys-flight` | The Node addon behind `@cosys/arrow-flight`. | [crates.io](https://crates.io/crates/cosys-flight) |
| `cosys-flight-core` | What that addon runs: the Flight SQL server over local Parquet files. | [crates.io](https://crates.io/crates/cosys-flight-core) |
| `cosys-plugin-media` | A WebAssembly plugin that reads the container of a sound or video file, and reports its length, size and codec. | [crates.io](https://crates.io/crates/cosys-plugin-media) |
| `cosys-plugin-pdf` | A WebAssembly plugin that reads the text of each page of a PDF. | [crates.io](https://crates.io/crates/cosys-plugin-pdf) |
| `cosys-penlog` | PenLog in Rust: the same records, tiles and rules as `@cosys/penlog`, on SQLite, RocksDB or Postgres. | [crates.io](https://crates.io/crates/cosys-penlog) |

<!-- cosys-crates:end -->

## Licence

Apache-2.0. The optional `typeql` dependency is under MPL-2.0.

## More

The [TypeScript package's README](https://github.com/cosys-work/cosys/tree/main/packages/penlog) explains the records, the door, redaction and the kinds of answer in more detail.

For further information, support and collaboration, see [cosys.work](https://cosys.work).
