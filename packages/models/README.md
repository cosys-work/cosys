# @cosys/models

Models that run on a person's own device: which files to download, how large they are, the digest each must match, and the rules of the download. It names no host, opens no connection and runs no model.

For a coding agent: [`skills/cosys-models/SKILL.md`](skills/cosys-models/SKILL.md) has short examples and the rules to keep.

## Install

```sh
npm install @cosys/models
```

It is also on JSR as [`@cosys/models`](https://jsr.io/@cosys/models). Its one dependency is `@cosys/crypto`, for the digest.

## Usage

The catalogue holds one model in two downloads: Gemma 4 E2B for text (3.3 GB), and its projector (557 MB), which lets the same model read images and sound. Each file has its size, its SHA-256 and the upstream commit it was read at.

```ts
import { downloadModel, hostsOf, MODELS } from '@cosys/models';

// The address each file has on the host you chose.
const served = MODELS.map((model) => ({
  ...model,
  files: model.files.map((file) => ({ ...file, url: `https://models.example.org/${file.name}` })),
}));

const outcome = await downloadModel(
  served[0],
  { store, fetcher, probe, capacity }, // yours
  { hosts: hostsOf(served), minRamBytes: 5 * 1024 ** 3, onProgress: ({ bytesWritten, totalBytes }) => {} },
);
```

## What a download does

1. It asks whether it may start: the device has the memory you ask for and room for the model twice over, every file has a digest and comes from a host you listed, and the connection is Wi-Fi. A person may choose mobile data. A connection that could not be identified is refused.
2. It fetches one file at a time into staging, and carries on from what an earlier attempt left there.
3. It checks the file's SHA-256, and only then moves it into place. A file that does not match is thrown away.

So a file in place is a file that was checked, and a model is installed when every one of its files is there at its full size.

## API

| Export                                           | What it is                                                                                                          |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `MODELS`, `LICENCE`                              | The catalogue, and the licence of the models in it.                                                                 |
| `modelBytes(model)`, `runBytes(model, models)`   | The size of a model's files, and with those of the model it extends.                                                |
| `isPinned(model)`, `hostOf(url)`, `hostsOf(models)` | Whether every file can be checked, and the hosts a list is fetched from, for an app's own allowlist.             |
| `deviceGate(capacity, bytes, minRamBytes)`       | Whether a device has the memory and the room. A figure that could not be read counts as no.                         |
| `downloadRefusal(model, capacity, connection, rules)` | Why a download will not start, or `null`.                                                                      |
| `downloadModel(model, deps, options)`            | The download. It answers with an outcome and does not throw for a failed one. `onEvent` tells your log what happened. |
| `isInstalled`, `installedBytes`, `stagedBytes`   | What is on the device.                                                                                              |
| `pruneUnlisted(store, models)`                   | Removes the models a new version of your app no longer lists.                                                       |
| `Fetcher`, `NetworkProbe`, `ModelStore`          | What you supply: the bytes, the kind of connection, and the folder.                                                 |

## The cosys packages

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

## Licence

Apache-2.0. See [LICENSE](./LICENSE). The models have licences of their own: every one in the list is under the Apache License 2.0 too.

## More

For further information, support and collaboration, see [cosys.work](https://cosys.work).
