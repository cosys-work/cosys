# @cosys/inq

InQ is a database written in ink and read with queries. Records are added and never changed. Devices that write apart
come to agree when they share what they have, and every answer says whether it can still change.

It is built on [PenLog](../penlog/README.md), where new ideas are tried first.

```sh
npm install @cosys/inq @cosys/crypto zod
```

- **[The guide](tutorial/README.md)** has ten pages, from the first record to an app that people rely on.
- **[The reference](tutorial/reference.md)** has every name.
- **[The skill](skills/cosys-inq/SKILL.md)** has the rules for a coding agent. Point yours at it, or copy its folder into `.claude/skills/`.

## Why use InQ

- **Nothing is overwritten.** Most databases keep the last value and lose the one before it. InQ keeps every version, with who wrote it
  and when, so "who changed this?" always has an answer.
- **The log is the truth, and the rest is a cache.** As Pat Helland put it, "The truth is the log. The database is a cache of a subset
  of the log." ([Immutability Changes Everything](https://cacm.acm.org/practice/immutability-changes-everything), 2015). Your tables, indexes and
  screens are made from the records. If one is wrong or you need another, throw it away and make it again.
- **You can go back in time.** `latest(entity, { asOf })` says how a thing stood at a date, and `db.asOf` answers any question as of a
  snapshot. The one eraser is `redact`. What you forget is gone from the past too, and that is on purpose.
- **Devices agree without a referee.** Each one writes offline. When they share, they join what they have, and the order does not matter.
  A kind says how its records merge, so most conflicts never arise. When two people correct one thing differently, you see both.
- **An answer says whether it can change.** More records can add to a list of what happened, and can move an average. InQ marks the
  first `settled` and the second `as-held`, so your app knows when to say "so far".
- **Space is cheap, and compute is not.** A kept version is there to be read, and need not be worked out or asked for again.

It costs disk and some speed. In one test 10,000 things were updated a million times. A table in which each row was signed and encrypted ended at 18 MB, and
the log at 1.5 GB on SQLite, with all million versions in it. One save took just under a millisecond, about three times as long
as in that table. If you only ever need the last value, on one device, a plain table serves you better.

## Write and read

The `ts` examples below are one program, and a test runs it.

```ts
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { generateSigningKey, randomBytes } from '@cosys/crypto';
import { kind, records, signerOf } from '@cosys/inq';
import { openFolder } from '@cosys/inq/node';
import { z } from 'zod';

const Reading = kind('reading@1', {
  body: z.object({ degrees: z.number(), place: z.string() }),
  samples: [{ degrees: 20.5, place: 'roof' }, { degrees: 'warm' }], // one it takes, one it refuses
});

const db = await openFolder(mkdtempSync(join(tmpdir(), 'inq-')), {
  key: randomBytes(32), // from the system's keystore in a real program
  kinds: [Reading],
  signer: signerOf(generateSigningKey()),
});

const readings = records(db, Reading);
const first = await readings.add({
  entity: 'sensor:1',
  stamp: 1,
  body: { degrees: 11, place: 'roof' },
});
await readings.replace({ entity: 'sensor:1', stamp: 2, body: { degrees: 19, place: 'roof' } });

(await readings.latest('sensor:1')).value?.body.degrees; // => 19
(await readings.history('sensor:1')).value.length; // => 2
```

`replace` rubs nothing out. The first reading is still there, and the second says that it takes its place.

Several programs on one device can open the same folder, with the same key. Each reads what the others wrote, and nothing that one of
them forgot. With engines of your own choice and `copies`, give the programs the same store for `copies` too.

## Merge

Devices may each write about one thing. A kind's `archetype` says how those records merge, and every device that holds the same ones
gets the same `value`, in whatever order they came.

```ts
import { InQ, kindsOf, memoryEngine, memoryVault, parts } from '@cosys/inq';

const Offer = kind('offer@1', {
  body: z.object({ price: z.number(), sold: z.boolean() }),
  samples: [{ price: 40, sold: false }],
  archetype: parts({ price: 'least', sold: 'any' }), // each part its own way
});
const market = await InQ.open({
  engine: memoryEngine(), // gone when the program ends
  vault: memoryVault(),
  signer: signerOf(generateSigningKey()),
  door: () => null,
  ...kindsOf([Offer]),
});
const offers = records(market, Offer);
await offers.add({ entity: 'bike:1', stamp: 1, body: { price: 40, sold: false } });
await offers.add({ entity: 'bike:1', stamp: 2, body: { price: 35, sold: true } });
await offers.add({ entity: 'bike:1', stamp: 3, body: { price: 38, sold: false } });
(await offers.value('bike:1')).value; // => { price: 35, sold: true }
```

`monoidal` adds up, `algebraic` takes the greatest number or the union of lists, `least` the least, `any` and `every` join true and
false, and `ranked` takes the body with the highest `rank`. `versioned('categorical')` keeps the latest, and is what `replace` needs when
a kind names an archetype. A table for `Sql` with `merged` has a row for each thing, holding what its records come to.

## Ask

An answer says in `standing` how far to trust it. `settled` is never taken back by a later record. `as-held` is right for
what this device holds now, and may change when more arrives.

```ts
import { buckets, containing, means } from '@cosys/inq';

(await containing(db, 'reading@1', { place: 'roof' })).standing; // => 'settled'

const series = { concept: 'reading@1', path: 'degrees', every: 10 };
(await buckets(db, series)).value; // => [{ at: 0, count: 2, least: 11, greatest: 19 }]
(await means(db, series)).standing; // => 'as-held'
```

## Large records that change a little

A new version of a large record mostly repeats the old one. Where a kind allows it, InQ keeps only what changed. You still give and get
whole bodies.

```ts
import { diffRecords, frame, withDiffs } from '@cosys/inq';

const Scan = withDiffs(
  kind('scan@1', {
    body: z.object({ cells: z.array(z.number()) }),
    samples: [{ cells: [1, 2] }, {}],
  }),
);
const scanLog = await InQ.open({
  engine: memoryEngine(),
  vault: memoryVault(),
  signer: signerOf(generateSigningKey()),
  door: () => null,
  ...kindsOf([Scan]),
});
const scans = diffRecords(scanLog, Scan);
const cells = Array.from({ length: 1000 }, (_, i) => i);
const firstScan = await scans.add({ entity: 'roof', stamp: 1, body: { cells } });
await scans.replace({ entity: 'roof', stamp: 2, body: { cells: cells.with(500, -1) } });
(await scans.latest('roof')).value?.body.cells[500]; // => -1

// Every version of the list as tensors, with each part held once.
const { value: frames } = await scans.frames('roof', 'cells');
frame(frames, 0)[500]; // => 500

// Forgetting a version leaves the later ones readable.
await scanLog.redact([firstScan], { stamp: 3 });
(await scans.latest('roof')).value?.body.cells[500]; // => -1
```

It pays for texts and lists of some kilobytes. A small record is written whole.

## Tables to search

A question that goes by what is in the records, and is asked often, can have a table in SQLite. Each version is a row there.

```ts
import { VersionedTables } from '@cosys/inq';
import Database from 'better-sqlite3';

const file = new Database(':memory:'); // in an app a file of its own, opened with SQLCipher
const tables = new VersionedTables({
  log: market,
  run: async (text, params) => {
    const s = file.prepare(text);
    if (s.reader) return s.all(...params) as Record<string, unknown>[];
    s.run(...params);
    return [];
  },
  tables: {
    offer: {
      concept: 'offer@1',
      columns: { price: { path: 'price', type: 'int' } },
      foundBy: [['price']],
    },
  },
});
await tables.follow(); // at the start and after every write
file.prepare('select entity, price from offer where price < 39 order by price').all();
// => [{ entity: 'bike:1', price: 35 }, { entity: 'bike:1', price: 38 }]
```

`offer` has the versions in force and `offer_versions` all of them, so it also answers how things stood at a stamp. `versionedReads` makes such
tables from a PrismQL schema, and gives them typed to Drizzle or Prisma with `drizzleWith` from `@cosys/inq/drizzle` and `prismaWith` from
`@cosys/inq/prisma`.

## Forget

Each record has a key of its own. To forget a record is to destroy its key, and then nobody can read it again.

```ts
await db.redact([first], { stamp: 3 });
(await db.explain(first)).state; // => 'redacted'
(await containing(db, 'reading@1', { place: 'roof' })).value.length; // => 1
```

Its concept, author, stamp and links stay, so other records can still point at it.

## Back up

```ts
import { Backup } from '@cosys/inq';
import { folderKeeper } from '@cosys/inq/node';

// A folder on another disk, under a key kept away from this device.
const backup = new Backup(
  folderKeeper(mkdtempSync(join(tmpdir(), 'inq-backup-'))),
  randomBytes(32),
);
(await db.backUp(backup, Date.now())).keys; // => 1
(await backup.check()).keys; // => 1
db.close();
```

Call it each day. It holds the records with their keys, and `db.restore(backup)` brings them into a new folder. What you forgot can be got
back for 31 days after the next backup, since older copies go then.

## What is in it

| To do this                | Use                                                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Open                      | `openFolder` from `@cosys/inq/node`, or `InQ.open` with an engine and a vault of your choice                                               |
| Choose where it lives     | `sqlEngine` (SQLite, DuckDB), `pgEngine`, `kvEngine` (RocksDB), `memoryEngine`, and `encryptedEngine` over any                             |
| Say what records hold     | `kind`, `kindsOf`, with Zod, Valibot, ArkType or anything that follows Standard Schema                                                     |
| Write, read one thing     | `records`: `add`, `replace`, `latest`, `history`, `all`, `watch`                                                                           |
| Share                     | `log.push` and `log.pull` with `couchRemote` or `s3Remote`, under `encrypted` so that the server cannot read them                          |
| Merge what many wrote     | `archetype` on a kind, with `parts` and `versioned`; then `value`, or `merged` on a table of `Sql`                                         |
| Ask                       | `containing`, `heads`, `versions`, `points`, `buckets`, `means`, `latest`, `nearest`, `within`, and `Sql`                                  |
| Level a person's devices  | `sync` with a `Mailbox` over `couchKeeper` or `s3Keeper`; `Groups` and `devicesOf` give each device its own key, so a lost one is shut out |
| Report a stolen key       | `StolenKeys`, given to `openFolder` or `InQ.open` as `stolen`, and `reportOf`                                                              |
| Back up                   | `log.backUp` and `log.restore` with a `Backup`, over `folderKeeper` or a mailbox's keeper                                                  |
| Answer a request to erase | `log.redact`, then `receiptOf`. A receipt is what its holder signs, and proves nothing                                                     |
| Ask why                   | `sql.derive` gives every way to a row; `readAs` reads them as a count, a cost, or what you trust. `paths` follows links in the same way    |
| Keep only what changed    | `withDiffs` on a kind, then `diffRecords` in place of `records`; `frames`, `frame` and `stacked` for tensors                               |
| Search by what is in them | `VersionedTables`, or `versionedReads` with Drizzle or Prisma                                                                              |
| Report                    | `flatFrontier`, `csvOf`, `exported`                                                                                                        |
| Give an agent tools       | `agentTools`                                                                                                                               |

[The guide](tutorial/README.md) explains each of them.

## InQ and PenLog

- **InQ keeps its promises.** From 1.0.0, a name listed here is not removed or given another meaning before 2.0.0. A test holds
  the package to its list of names.
- **PenLog is where research goes on.** It has more in it, such as arrays, graph engines, files and seals. Those may still change.
- **What PenLog proves moves into InQ** in a minor version, once its form has settled. A faster or safer PenLog reaches you
  in a new InQ.
- **InQ names one exact PenLog,** the version it was tested with. `npm install @cosys/inq` brings it, so you do not install PenLog
  yourself.
- **If your app also installs PenLog, give it the version InQ names.** With another version npm installs two copies, and the one
  loaded last then opens the logs of both. `npm ls @cosys/penlog` shows what you have.
- **They share one format.** An `InQ` is a `PenLog`, and each opens what the other wrote. So labels inside the stored
  records, such as `penlog-record/1`, keep that name.
- **An error is an `InQError`.** It is PenLog's `PenError`, so that is the `name` it shows.

## Why InQ matters

This part is for people who want to work on InQ or PenLog. Its ideas are older than it is, and the work is to make them
ordinary enough for any app.

- **Immutability changes everything.** What never changes can be copied, cached and checked anywhere, and no copy is ever stale. So a
  record's id is made from its contents, and there is no update in the format. Keep it so: a change that needs to alter a stored
  record is the wrong change.
- **Keeping CALM.** Hellerstein and Alvaro describe a theorem that says when devices need not wait for each other: "A program has a
  consistent, coordination-free distributed implementation if and only if it is monotonic."
  ([Keeping CALM](https://arxiv.org/abs/1901.01930), 2020). Monotonic means that more input never takes back an answer. `standing` is that
  theorem, shown to the app. A new way to ask has to say which side of the line it is on.
- **Complete CALM.** Hellerstein extends this to specifications that allow several right answers, and shows that one which is
  not monotone needs commitments that cannot be taken back ([Complete CALM](https://arxiv.org/abs/2602.09435), 2026). In a log, such a commitment is
  somebody saying that no more will come. `Sql` answers such a question with a `deferral` that names the commitment it lacks. Signed
  commitments of that kind are in PenLog, and come to InQ when their form has settled.
- **The log, and not the cache.** Tables, indexes, copies and merged values can all be made again from the records. Test that each one
  can. Never let one hold the only copy of something, and never send a merged value without the records it came from.
- **Space is cheap, and compute is not.** That is why versions are kept and worked-out values are cached. Disk still counts on a phone,
  so bring the size on disk along with the speed when you propose a change.
- **Time travel, unless you have an eraser.** Every reader takes a point in the past. Redaction is the eraser, and it has to hold there too: a
  reader that shows a forgotten record at an earlier date is a fault.
- **Monotone convergence over conflict resolution.** Records join by union. A record that comes twice counts once, and the merge gives the same value in any order. So no code has to pick a winner after the fact. Some
  disagreements are between people, and the software should show those and leave them to people.

New ideas are tried in PenLog first. One moves here when its form has settled, with its name in the reference and an example that runs.

## The @cosys packages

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
