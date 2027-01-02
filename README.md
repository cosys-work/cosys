# cosys packages

The source of the `@cosys` TypeScript packages, exactly as they are published to JSR and npm. Most are the shared layer under the apps we build at [cosys.work](https://cosys.work): cryptography, an append-only record, logging, QR codes, peer-to-peer sync, posts, and bridges to other systems. `@cosys/func` and `@cosys/graphoidal` stand on their own, as a small standard library and a course. `@cosys/parquet`, `@cosys/arrow-flight` and `@cosys/datafusion` open Apache Arrow's tools to TypeScript, through Rust addons in `crates/`. None of them is tied to one domain.

<!-- cosys-counts -->
**24 packages and 11 crates.** The packages are 23 under `@cosys` and the `cosyswork` toolkit. 10 of the crates are on crates.io.

### Packages

<!-- cosys-packages:start (edit the root README, then node scripts/check-readmes.mjs --write) -->

| Package               | Version | What it is                                                                                                                                                                                                                                     | JSR                                       | npm                                                      |
| --------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------- |
| `@cosys/crypto`       | 1.3.3   | Primitives over `@noble`, pinned to exact versions: hashing, signing, ciphers, key agreement, a PIN verifier, base64 and ULIDs.                                                                                                                | [jsr](https://jsr.io/@cosys/crypto)       | [npm](https://www.npmjs.com/package/@cosys/crypto)       |
| `@cosys/record`       | 1.3.3   | The substrate of an append-only record: timestamps, references and tombstones, signed rows, the registries of kinds, roles and claims, and views.                                                                                              | [jsr](https://jsr.io/@cosys/record)       | [npm](https://www.npmjs.com/package/@cosys/record)       |
| `@cosys/log`          | 1.3.3   | A typed logger: a closed code catalogue, primitive fields only, a buffered queue that never blocks, a sink the app supplies, and crash capture.                                                                                                | [jsr](https://jsr.io/@cosys/log)          | [npm](https://www.npmjs.com/package/@cosys/log)          |
| `@cosys/qr`           | 1.3.3   | A QR code encoder with no dependencies: byte mode at level M, versions 1 to 20. It returns the matrix; drawing is yours.                                                                                                                       | [jsr](https://jsr.io/@cosys/qr)           | [npm](https://www.npmjs.com/package/@cosys/qr)           |
| `@cosys/models`       | 1.3.3   | Models that run on a person's own device: which files to download, their sizes and digests, and the rules of the download. It names no host, opens no connection and runs no model. | [jsr](https://jsr.io/@cosys/models) | [npm](https://www.npmjs.com/package/@cosys/models) |
| `@cosys/peer`         | 2.0.0   | Sync between devices: identity, pairing, an encrypted wire, a mailbox for delivery while offline, grants, revocation, and erasure with signed receipts.                                                                                        | [jsr](https://jsr.io/@cosys/peer)         | [npm](https://www.npmjs.com/package/@cosys/peer)         |
| `@cosys/mailbox`      | 2.0.0   | The server side of that mailbox: signed sign-in, five-minute CouchDB tokens that open one mailbox in one direction, and the directory of signed records. It cannot read the mail. No dependencies.                                             | [jsr](https://jsr.io/@cosys/mailbox)      | [npm](https://www.npmjs.com/package/@cosys/mailbox)      |
| `@cosys/piroh`        | 0.1.2   | Direct, encrypted connections between two devices in Node.js, Bun and Deno, for `@cosys/peer`: they meet through one relay you name and talk directly when their networks allow it. A native addon, installed for you on the common platforms. | [jsr](https://jsr.io/@cosys/piroh)        | [npm](https://www.npmjs.com/package/@cosys/piroh)        |
| `@cosys/posts`        | 1.3.3   | Posts, reactions, reshares, votes and views as signed rows addressed to an audience.                                                                                                                                                           | [jsr](https://jsr.io/@cosys/posts)        | [npm](https://www.npmjs.com/package/@cosys/posts)        |
| `@cosys/bridge`       | 1.3.4   | Connects a foreign protocol to the peer network: an inbox, a codec to signed rows that each name their origin, and an outbox. Runs on a server.                                                                                                | [jsr](https://jsr.io/@cosys/bridge)       | [npm](https://www.npmjs.com/package/@cosys/bridge)       |
| `@cosys/plugins`      | 1.3.3   | A host for WebAssembly plugins: a module runs only if its SHA-256 is the one its manifest pins and it imports only the host functions its manifest grants, one event at a time.                                                                | [jsr](https://jsr.io/@cosys/plugins)      | [npm](https://www.npmjs.com/package/@cosys/plugins)      |
| `@cosys/patro`        | 1.3.3   | Bikram Sambat dates with no dependencies: AD to BS and back for BS 1970 to 2090, month and year lengths, the fiscal year, and month names in English and Nepali.                                                                               | [jsr](https://jsr.io/@cosys/patro)        | [npm](https://www.npmjs.com/package/@cosys/patro)        |
| `@cosys/meta`         | 1.4.0   | An SDK for MACER records: records by level, a log that is only ever appended to, merges, models, views, seals and time, with its laws as seeded property tests. No dependencies.                                                               | [jsr](https://jsr.io/@cosys/meta)         | [npm](https://www.npmjs.com/package/@cosys/meta)         |
| `@cosys/cbor`         | 1.3.3   | Deterministic CBOR, from CBOR.js carried inside the package under its MIT licence, with types for the part the codecs use.                                                                                                                     | [jsr](https://jsr.io/@cosys/cbor)         | [npm](https://www.npmjs.com/package/@cosys/cbor)         |
| `@cosys/prismql`      | 1.3.3   | Prisma's operations over append-only records, as typed JSON: each is access-checked, and each says whether its answer is settled or which signed commitment it waits for. For Drizzle, Prisma or any SQL driver. | [jsr](https://jsr.io/@cosys/prismql) | [npm](https://www.npmjs.com/package/@cosys/prismql) |
| `@cosys/penlog`       | 1.4.1   | An append-only database of signed, encrypted records that syncs without a server that decides. Records can be redacted, answers say whether they can still change, and it runs on SQLite, Postgres, RocksDB or DuckDB. It comes with a tutorial. | [jsr](https://jsr.io/@cosys/penlog) | [npm](https://www.npmjs.com/package/@cosys/penlog) |
| `@cosys/inq`          | 1.0.0   | InQ, the stable database for app developers, built on PenLog: records are added and never changed, every answer says whether it can still change, and devices that write apart come to agree. It comes with a guide. | [jsr](https://jsr.io/@cosys/inq) | [npm](https://www.npmjs.com/package/@cosys/inq) |
| `@cosys/macer`        | 1.4.0   | The MACER records in TypeScript: types, CBOR codecs over `@cosys/cbor`, validity checks and JSON.                                                                                                                                              | [jsr](https://jsr.io/@cosys/macer)        | [npm](https://www.npmjs.com/package/@cosys/macer)        |
| `@cosys/func`         | 1.3.3   | A small functional standard library: `pipe`, `Maybe`, `Result`, `List`, `Task`, monoids and groups, and their laws as code that checks them, with a tutorial. No dependencies.                                                                 | [jsr](https://jsr.io/@cosys/func)         | [npm](https://www.npmjs.com/package/@cosys/func)         |
| `@cosys/graphoidal`   | 1.3.3   | Graphs, hypergraphs and the categories they generate, on `@cosys/func`: search, shortest paths, topological order, paths and walks, with a tutorial.                                                                                           | [jsr](https://jsr.io/@cosys/graphoidal)   | [npm](https://www.npmjs.com/package/@cosys/graphoidal)   |
| `@cosys/parquet`      | 0.3.0   | Reads local Parquet files, only the columns and rows you name, through a native addon, installed for you on the common platforms.                                                                                                              | [jsr](https://jsr.io/@cosys/parquet)      | [npm](https://www.npmjs.com/package/@cosys/parquet)      |
| `@cosys/arrow-flight` | 0.2.2   | Starts an Arrow Flight SQL server on this machine over a folder of Parquet files, behind a token, through a native addon, installed for you on the common platforms.                                                                           | [jsr](https://jsr.io/@cosys/arrow-flight) | [npm](https://www.npmjs.com/package/@cosys/arrow-flight) |
| `@cosys/datafusion`   | 0.3.1   | SQL and Substrait queries over tables you pass in, run by DataFusion through a native addon, installed for you on the common platforms. Queries only.                                                                                          | [jsr](https://jsr.io/@cosys/datafusion)   | [npm](https://www.npmjs.com/package/@cosys/datafusion)   |

<!-- cosys-packages:end -->

### Toolkit

| Package     | Version | What it is                                                                                                                                                 | npm                                            |
| ----------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `cosyswork` | 0.6.0   | The toolkit for building peer-to-peer, local-first apps with these packages and your coding agent: a catalogue, an installer and a skill for each package. | [npm](https://www.npmjs.com/package/cosyswork) |

### Crates

| Crate                   | Version | What it is                                                                                                      | crates.io                                                   |
| ----------------------- | ------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `piroh`                 | 0.1.2   | An iroh endpoint that reaches one relay and the peers it introduces: the direct transport of the peer network.  | [crates.io](https://crates.io/crates/piroh)                 |
| `prelay`                | 0.1.3   | iroh-relay with an access check, so only an application's own builds can use the relay.                         | [crates.io](https://crates.io/crates/prelay)                |
| `cosys-parquet`         | 0.1.1   | The Parquet reader behind `@cosys/parquet`.                                                                     | [crates.io](https://crates.io/crates/cosys-parquet)         |
| `cosys-datafusion`      | 0.2.0   | The Node addon behind `@cosys/datafusion`.                                                                      | [crates.io](https://crates.io/crates/cosys-datafusion)      |
| `cosys-datafusion-core` | 0.2.0   | What that addon runs: SQL and Substrait plans over tables you pass in.                                          | [crates.io](https://crates.io/crates/cosys-datafusion-core) |
| `cosys-flight`          | 0.1.1   | The Node addon behind `@cosys/arrow-flight`.                                                                    | [crates.io](https://crates.io/crates/cosys-flight)          |
| `cosys-flight-core`     | 0.1.1   | What that addon runs: the Flight SQL server over local Parquet files.                                           | [crates.io](https://crates.io/crates/cosys-flight-core)     |
| `cosys-plugin-media`    | 0.1.1   | A WebAssembly plugin that reads the container of a sound or video file, and reports its length, size and codec. | [crates.io](https://crates.io/crates/cosys-plugin-media)    |
| `cosys-plugin-pdf`      | 0.1.1   | A WebAssembly plugin that reads the text of each page of a PDF.                                                 | [crates.io](https://crates.io/crates/cosys-plugin-pdf)      |
| `cosys-penlog`          | 0.5.1   | PenLog in Rust: the same records, tiles and rules as `@cosys/penlog`, on SQLite, RocksDB or Postgres. | [crates.io](https://crates.io/crates/cosys-penlog) |
| `cosys-piroh`           | 0.1.0   | The Node addon behind `@cosys/piroh`. It reaches npm inside that package.                                       | not published                                               |

Each package has its own README in `packages/<name>/` with the API and examples, and a skill for coding agents in `packages/<name>/skills/`.

The repository also holds Lean 4 proofs of the model behind the packages, in `proofs/`. See
[Proofs](#proofs).

## Install

```sh
deno add jsr:@cosys/peer      # Deno
npm install @cosys/peer       # Node.js or Bun, from npm
```

They run on Deno, Node.js and Bun. The npm copies carry compiled JavaScript, which plain Node.js runs, with the TypeScript sources beside it. On Deno, install from JSR; on Node.js and Bun, from npm. In a React Native or Expo app, install from npm: only the npm copy of `@cosys/crypto` carries the React Native entropy source.

## Proofs

`proofs/` holds Lean 4 proofs of the results in our paper *Collaboration Is Composition: Mealy
Machines over Signed Records in Poly and Org* ([doi:10.5281/zenodo.24026645](https://doi.org/10.5281/zenodo.24026645)). `CosysCore`, in core Lean, covers the polynomial-functor results, registries of pairings in Org, gluing of
record sets and trust as a fibration over observers. `CosysCalco`, on Mathlib, covers congruence,
order independence for monotone boxes, claims as types and grades. `CosysSocial`, on both, holds
the results of our second paper, *What Absence Costs*
([doi:10.5281/zenodo.24978085](https://doi.org/10.5281/zenodo.24978085)): the sort of social facts into those that ask
only for records and those that ask for an absence, CALM for social facts, seals and authority
rules. Build instructions and a map from files to results are in
[proofs/README.md](proofs/README.md).
Release `proofs-v1.0.0` is archived on Zenodo under the DOI
[10.5281/zenodo.24026063](https://doi.org/10.5281/zenodo.24026063), and release `proofs-v1.1.0`,
which adds `CosysSocial`, under the DOI
[10.5281/zenodo.24566342](https://doi.org/10.5281/zenodo.24566342). Release `proofs-v1.2.0` adds
the results for parties on different versions and for bounded storage, under the DOI
[10.5281/zenodo.24626245](https://doi.org/10.5281/zenodo.24626245).

## Contributing

The packages are developed here, in the open. Issues and pull requests are welcome for the packages, the crates, `cosyswork` and the proofs.

[CONTRIBUTING.md](CONTRIBUTING.md) says how to check a change and what a pull request needs. [GOVERNANCE.md](GOVERNANCE.md) says who decides what, and [MAINTAINERS.md](MAINTAINERS.md) lists the maintainers. Report a security problem privately, as [SECURITY.md](SECURITY.md) describes.

Make changes to a package in `packages/`. The copies in `npm/` are written from it by `node scripts/build-npm.mjs`, so run that after a change and commit both; never edit `npm/` by hand. Each package's tests are in `packages/<name>/tests/`, and `npx vitest run` runs them all, with the examples in the skills and tutorials; `.github/workflows/checks.yml` has the install line they need. The workflow in `.github/workflows/publish.yml` publishes each release to JSR and npm with provenance, so every version links back to the commit that built it.

## Licence

Apache-2.0. See [LICENSE](LICENSE).

## More

For more information, support, or to collaborate, see [cosys.work](https://cosys.work).
