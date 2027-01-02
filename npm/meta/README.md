# @cosys/meta

The SDK for MACER, our formal model of records, and MAVEN, its behaviour side: models, actions and
views over those records.
No dependencies.

For a coding agent: [`skills/cosys-meta/SKILL.md`](skills/cosys-meta/SKILL.md) has short examples and the rules to keep.

- **Declaring**: `concept`, `metatype`, `archetype`, `one` and `many` make the levels as plain values;
  `versioned`, `product`, `allOf`, `extend` and `path` compose them.
- **MACER**: `Concept`, `Rec`, `Registry`; `PenLog` and `penGuard` (pen only);
  archetype merges and `needsSeal`; time-based MACER in `time` (strike-outs, windows, private drafts).
- **MAVEN**: `Model`, `View`, `read`, `readAsOf`; the kernel signature `KERNEL` with its 21
  operations; seals (`sealCounts`); natural transformations in `nat`.
- **Laws**: `forAll` with a seed and shrinking, and `mergeLaws`, `orderFree`, `penLaw`,
  `monotoneView`, `naturality`, `doors`. Small generators are in `src/testing.ts`.

## Declare a concept

```ts
import {
  categorical,
  concept,
  has,
  metatype,
  number,
  numerical,
  one,
  text,
  versioned,
} from '@cosys/meta';

const clinical = metatype({ name: 'clinical', version: 1, rules: [has('unit')] });

const plan = concept({
  name: 'care-plan',
  version: 1,
  metatype: 'medical',
  archetype: versioned(categorical),
  fields: { goal: text() },
  relations: { patient: one('patient', 'patient') },
});
const reading = concept({
  name: 'reading',
  version: 1,
  metatype: 'medical',
  archetype: numerical,
  kinds: [clinical],
  fields: { value: number({ min: 0 }), unit: text() },
});
plan.concept.archetype._tag; // => 'versioned'
```

The library's own metatypes and archetypes are a sealed set. They alone decide how records merge, when a
step needs a seal and whether a concept has versions. `match` branches on them, and does not compile while
a case is missing. Yours go in `kinds`, as many as you like. Their rules narrow what a record may hold and
never change a merge, so a device without them can still keep and pass on the records.

| To compose | Use                                              | What you get                                                                                |
| ---------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Merges     | `product({ total: monoidal, place: algebraic })` | Each part merges its own way. It needs a seal when one part does.                           |
| Joins      | `least`, `any`, `every`, `ranked`                | The least, true once one says so, true while all do, the highest `rank`. None needs a seal. |
| Versions   | `versioned(categorical)`                         | A new version names the one before it, and none is erased.                                  |
| Domains    | `allOf('medical', 'temporal')`                   | The invariants of both, in whichever order you give them.                                   |
| Rules      | `metatype({ name, version, from, rules })`       | All the rules of those in `from`, and yours.                                                |
| Concepts   | `extend(plan, { name, version, fields })`        | All that `plan` has, and more.                                                              |
| Relations  | `path(all, 'plan', 'patient', 'clinic')`         | One relation, which `follow` walks and `andThen` continues.                                 |

Every one of these is plain data. `declarationText` gives the same text for the same content, so you can
hash it, and `parseArchetype`, `parseMetatype` and `parseKind` read one that was sent to you.

## Keep a log

`PenLog.of(records)` holds records in memory, and each write gives a new log. `PenLog.open` gives a log that is kept. When the program has loaded
`@cosys/penlog`, that package keeps it on disk, and sealed if you give a vault. Otherwise it is in memory too, and an engine or a vault is refused.
Either way `read`, `readAsOf` and `run` take it, and `PenLog.held(log)` is what it holds now, for everything else:

```ts
import { PenLog } from '@cosys/meta';

const kept = await PenLog.open({
  door: (r) => (r.author === 'mallory' ? 'not on the roll' : null),
});
await kept.append([
  {
    id: 'a',
    concept: 'note@1',
    author: 'ana',
    stamp: 1,
    entity: 'page:1',
    refs: [],
    body: 'hello',
  },
]);
(await PenLog.held(kept)).size; // => 1
```

```ts
import { gen, latestMerge, mergeLaws } from '@cosys/meta';

// One id names one record, so the id is drawn with its content.
mergeLaws('latest', latestMerge<number>(), (r) => {
  const stamp = gen.int(1, 3)(r);
  const value = gen.int(0, 2)(r);
  return { stamp, id: `${stamp}:${value}`, value };
});
```

In the CoSys repository, `npm run meta:test` runs its tests.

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
