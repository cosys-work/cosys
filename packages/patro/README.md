# @cosys/patro

Bikram Sambat (BS) dates in TypeScript, with no dependencies. It converts AD to BS and back for BS 1970 to 2090 (AD 1913-04-13 to 2034-04-13 or so), gives month and year lengths with how sure the table is of each year, names Nepal's fiscal year (from 1 Shrawan), and names the months in English and Nepali.

For a coding agent: [`skills/cosys-patro/SKILL.md`](skills/cosys-patro/SKILL.md) has short examples and the rules to keep.

Dates stay stored in AD; BS is a way of showing them. Outside the table it throws a `RangeError` rather than guessing.

```ts
import { bsToIso, isoToBs, fiscalYearOf, monthName, evidenceOf } from '@cosys/patro';

isoToBs('2026-04-14'); // { year: 2083, month: 1, day: 1 }
bsToIso({ year: 2082, month: 1, day: 1 }); // '2025-04-14'
fiscalYearOf(isoToBs('2026-11-05')).label; // '2083/84'
monthName(4, 'ne'); // 'साउन'
evidenceOf(2084); // 'projected'
```

## How sure the table is

BS month lengths are set each year by the calendar committee, so no formula gives them. Each year in the table carries its evidence:

| Evidence | Years | Meaning |
| --- | --- | --- |
| `verified` | 2080 to 2082 | Every month checked against the Ministry of Home Affairs' public-holiday notice in the Nepal Gazette (Vol. 72 No. 65, Vol. 73 No. 54, Vol. 74 No. 59). |
| `consensus` | the rest of 1970 to 2083 | Seven openly licensed tables agree. 2083 is here until the 2084 notice confirms its Chaitra (Vol. 75 No. 67 confirms the months before). |
| `disputed` | 1975, 1977, 1981, 1989, 1991, 1993, 1998, 2062 | At least one open table splits the year differently (the year's total always agrees), so a date inside the affected months may be a day off. |
| `projected` | 2084 to 2090 | No official calendar yet; the sources disagree. Corrected when the notices are published. |

Years after 2090 are not shipped: the sources do not agree on them.

## Sources and licences

- **The table** is copied, by a script and never by hand, from [medic/bikram-sambat](https://github.com/medic/bikram-sambat), `test-data/daysInMonth.json` at commit `aeaa7b88332384bddeea98c2445308d437966641` (npm `bikram-sambat@1.8.1`), licensed under the Apache License 2.0. Copyright the bikram-sambat contributors. Rows 2000 to 2090 are identical to [subeshb1/Nepali-Date](https://github.com/subeshb1/Nepali-Date) at `f14e0399` (MIT, Copyright (c) 2020 Subesh Bhandari).
- **The checks** read the Ministry of Home Affairs' notices at moha.gov.np (public-holidays for 2080 to 2083), and compared the open tables of dxillar/nepali-datetime (Apache-2.0), opensource-nepal/py-nepali (MIT), remotemerge/nepali-date-converter (MIT) and SandipGhimire/Nepali-Date-Library-NodeJS (MIT), on 2026-11-05.
- **Month names:** Nepali as the Ministry's gazette notices write them; English as commonly spelt in the Government's English notices. Spellings vary (Baishakh, Ashad, Paush...); an app may show its own.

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

This package is licensed under the Apache License 2.0 (`LICENSE`).
