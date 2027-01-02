# @cosys/log

A typed logger with a closed code catalogue. An app declares every code it may log and the fields each one carries, and a call names a code and those fields and nothing else. Fields are primitives (string, number, boolean or null), so an object, a free-form message or key material cannot be logged by accident. Records go into a buffered queue and out through a sink the app supplies, such as a database table.

For a coding agent: [`skills/cosys-log/SKILL.md`](skills/cosys-log/SKILL.md) has short examples and the rules to keep.

There is no logging library underneath, and it behaves the same in every build: only what is printed to the console may differ.

## Install

```sh
npm install @cosys/log
```

It is also on JSR as [`@cosys/log`](https://jsr.io/@cosys/log): `deno add jsr:@cosys/log`, or `npx jsr add @cosys/log` in a Node project. It depends on `@cosys/crypto` for record ids and `@cosys/record` for local time, both installed with it.

There is no root import. Import from the three modules: `@cosys/log/logger`, `@cosys/log/crash` and `@cosys/log/types`.

## Usage

```ts
import { installCrashHandlers } from '@cosys/log/crash';
import { errorFields, Logger } from '@cosys/log/logger';
import type { CoreLogFields, ErrorFields, LogSink } from '@cosys/log/types';

// The catalogue: every code this app may log, with its fields.
interface Codes extends CoreLogFields {
  'sync.started': { readonly peers: number };
  'sync.failed': ErrorFields;
}

const log = new Logger<Codes>({ consoleLevel: 'warn', deviceId: 'device-1' });
installCrashHandlers(log);

log.info('sync.started', { peers: 2 });
// log.info('sync.started', { peers: '2' }); // type error: the field is a number
// log.info('sync.done');                    // type error: not in the catalogue

try {
  await sync();
} catch (error) {
  log.error('sync.failed', errorFields(error)); // the name and stack frames, never the message
}

// Records made so far wait in memory; attaching a sink writes them.
const sink: LogSink = {
  async write(records) {
    await db.insert(records);
  },
};
log.attachSink(sink);
```

## How it behaves

- **A call never blocks.** It appends to a queue and returns. Nothing is awaited.
- **Records wait until there is a sink.** Records made before `attachSink`, for example while a database is still opening, are kept in memory and written when the sink arrives, so a failure during startup is not lost.
- **Writes are batched.** Up to 50 records per `write`. A flush starts two seconds after a record arrives, unless one is already pending.
- **A full buffer drops the oldest.** The queue holds 500 records. Past that the oldest go, and a `log.dropped` record with the count is written where the gap is, so a gap reads as a gap.
- **A failed write is retried, not looped.** The batch goes back to the front of the queue, `log.sink.failed` is printed to the console in every build, and the next flush tries again.
- **Fields are cleaned.** Strings are cut at 200 characters, a field that is `undefined` is left out, and a number that is not finite becomes `null`.
- **The console level only affects printing.** `consoleLevel` decides what is printed; every record reaches the sink whatever it is.

## API

| Module   | Export                         | What it is                                                                                                                                                                                                           |
| -------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `logger` | `Logger<F>`                    | The logger, typed by a catalogue `F` that extends `CoreLogFields`. `debug`, `info`, `warn` and `error` take a code and its fields. `attachSink`, `detachSink`, `flush`, `configure` and `buffered` manage the queue. |
| `logger` | `LoggerOptions`                | `consoleLevel`, `deviceId`, and an injectable clock, timer and console for tests.                                                                                                                                    |
| `logger` | `errorFields(error)`           | `{ errorName, stack }` for any thrown value: the error's name and up to eight stack frames. The message is never kept.                                                                                               |
| `crash`  | `installCrashHandlers(logger)` | Logs uncaught errors (React Native's global handler) and unhandled promise rejections through the logger, then calls the previous handler. Returns a function that removes both hooks.                               |
| `types`  | `LogRecord`                    | One stored record: a ULID `id`, `at` (ISO 8601 with offset), `level`, `code`, `fields` as JSON, and `deviceId`.                                                                                                      |
| `types`  | `LogSink`                      | `{ write(records): Promise<void> }`, where the records go.                                                                                                                                                           |
| `types`  | `CoreLogFields`                | The codes the logger writes itself, which every catalogue includes: `log.dropped`, `log.sink.failed`, `crash.fatal`, `crash.nonfatal` and `crash.unhandledRejection`.                                                |
| `types`  | `LOG_LEVELS`, `LEVEL_ORDER`    | `debug`, `info`, `warn`, `error`, and their order.                                                                                                                                                                   |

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

Apache-2.0. See [LICENSE](./LICENSE).

## More

For further information, support and collaboration, see [cosys.work](https://cosys.work).
