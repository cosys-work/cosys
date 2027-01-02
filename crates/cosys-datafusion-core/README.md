# cosys-datafusion-core

SQL and Substrait plans over tables you pass in as JSON, run by DataFusion 55.2. It keeps nothing between calls, and opens no file and no connection. [`@cosys/datafusion`](https://www.npmjs.com/package/@cosys/datafusion) is the same for Node.

## Install

```toml
[dependencies]
cosys-datafusion-core = "0.1"
```

## Use

```rust
let tables = r#"{ "t": { "columns": [["a", "int"], ["b", "text"]], "rows": [[1, "a"], [2, "b"], [3, "c"]] } }"#;
let sql = "SELECT b FROM t WHERE a > 1";

let rows = cosys_datafusion_core::execute_sql(tables, sql).await?;
assert_eq!(rows, r#"[{"b":"b"},{"b":"c"}]"#);

let plan = cosys_datafusion_core::sql_to_substrait(tables, sql).await?;
assert_eq!(cosys_datafusion_core::execute_substrait(tables, &plan).await?, rows);
```

A column is `text`, `int` or `bool`. The functions are async and need a Tokio runtime.

Queries only: SQL or a plan that would define a table, write or change the session is refused before it runs, and a plan reads only the tables you pass in, by name.

## Tests

```sh
cargo test --locked
```

They cover a plan giving the same rows as its SQL, and the refusal of a broken plan and of statements that write.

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

Apache-2.0. See [LICENSE](https://github.com/cosys-work/cosys/blob/main/LICENSE).

## More

For further information, support and collaboration, see [cosys.work](https://cosys.work).
