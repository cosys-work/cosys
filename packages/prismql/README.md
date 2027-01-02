# @cosys/prismql

Prisma's operations over MACER concepts, as typed JSON. Each is access-checked first, and each either
gives an answer that no later record takes back, or says which signed commitment it waits for
(Complete CALM). Records are kept through Drizzle, Prisma or any SQL driver. A coding agent can be pointed at
[the skill](skills/cosys-prismql/SKILL.md).

The examples below are one program, a small clinic, and this repository's tests run it. The comments
show the parts of each answer that matter.

## Set up

```ts
import Database from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { sha256Hex } from '@cosys/crypto';
import { versioned } from '@cosys/meta';
import { clientOf, defineSchema, drizzleRunner, Engine, ledgerSql, sqlStore } from '@cosys/prismql';

// Who signs when an answer needs a commitment: two of three.
const seal = { kind: 'quorum', parties: ['ana', 'bina', 'chandra'], need: 2 } as const;
const about = { version: 1, metatype: 'organisational' } as const;

const schema = defineSchema({
  patient: {
    // Its records have versions: a later one may replace an earlier.
    concept: { ...about, name: 'patient', archetype: versioned('categorical') },
    fields: { name: { type: 'string' } },
    seal,
  },
  reading: {
    concept: { ...about, name: 'reading', archetype: 'numerical', roles: ['patient'] },
    fields: {
      glucose: { type: 'number', min: 0 },
      place: { type: 'string', oneOf: ['home', 'clinic'] },
    },
    relations: { patient: { kind: 'one', concept: 'patient', role: 'patient' } },
    seal,
  },
  booking: {
    concept: { ...about, name: 'booking', archetype: 'categorical' },
    fields: { slot: { type: 'string' } },
    unique: ['slot'], // one booking holds a slot
    seal,
  },
  stock: {
    concept: { ...about, name: 'stock', archetype: 'monoidal' },
    fields: { change: { type: 'number' } },
    bound: { field: 'change', min: 0 }, // the running sum stays at zero or above
    seal,
  },
});

const file = new Database(':memory:');
for (const statement of ledgerSql('sqlite')) file.exec(statement);

let clock = 0;
const engine = new Engine({
  schema,
  store: sqlStore({ dialect: 'sqlite', run: drizzleRunner(drizzle(file), sql) }),
  access: { may: (key, ability, entity) => key !== 'guest' || entity === 'p:2' },
  hash: (text) => sha256Hex(new TextEncoder().encode(text)),
  now: () => (clock += 1),
  authentic: () => true, // check the author's signature here
});
const ana = clientOf(engine, 'ana');
const bina = clientOf(engine, 'bina');
```

The engine is given what it cannot know: who may do what (`access`; `tupleAccess` reads the
grants of `@cosys/meta`), a collision-resistant `hash`, the time, and whether a record that arrived was signed by its
author (`authentic`).

## Reads that never wait

```ts
const asha = await ana.patient.create({ data: { entity: 'p:1', name: 'Asha' } });
if (asha.kind !== 'effect') throw new Error(asha.reason);
const patient = { connect: { id: asha.value.id } };
for (const glucose of [110, 190])
  await ana.reading.create({ data: { entity: 'p:1', glucose, place: 'home', patient } });
await ana.reading.create({ data: { entity: 'p:2', glucose: 95, place: 'clinic' } });

await ana.reading.findMany({ where: { glucose: { gte: 180 } }, include: { patient: true } });
// => { standing: 'settled', value: [{ glucose: 190, place: 'home', patient: { name: 'Asha' } }] }

await ana.reading.aggregate({ _count: true, _max: { glucose: true } });
// => { standing: 'settled', value: { _count: { atLeast: 3 }, _max: { glucose: { atLeast: 190 } } } }
```

More readings can only raise a count or a maximum, so the answer is "at least".

## An average, which a later reading could change

Ask for what this device holds, marked as such, or for the answer under a close that has been signed.

```ts
const average = { where: { entity: 'p:1' }, _avg: { glucose: true } } as const;

await ana.reading.aggregate({ ...average, asHeld: true });
// => { standing: 'as-held', value: { _avg: { glucose: 150 } }, cut: { size: 2 } }

const december = { ...average, under: 'december' } as const;
const open = await ana.reading.aggregate(december);
// => { kind: 'deferral', needs: 'close', why: 'december is not closed yet' }

if (open.kind === 'deferral' && open.needs !== 'records' && open.proposal)
  for (const signer of ['ana', 'bina']) await engine.commit(signer, open.proposal);

await ana.reading.aggregate(december);
// => { standing: 'settled', value: { _avg: { glucose: 150 } }, under: { kind: 'close' } }
```

`commit` signs with a key this device holds. In an app each signer runs it on their own device, and the
records travel between them.

## Versions

A concept has versions when its archetype is `versioned`, from `@cosys/meta`. Only such a concept has `update`, `updateMany`, `upsert`
and `latest`. Each of the three writes a new version that names the one before it. The past values stay, and `versions: 'all'` shows
them. The current versions are all that this device holds, less those that another one held here replaces or a deletion ended.

```ts
const gita = await ana.patient.upsert({
  where: { entity: 'p:7' },
  create: { name: 'Gita' },
  update: { name: 'Gita Rai' },
});
// => { kind: 'effect', standing: 'as-held', did: 'create', value: { name: 'Gita' } }

await ana.patient.updateMany({
  where: { name: { startsWith: 'Gita' } },
  data: { name: 'Gita Rana' },
  asHeld: true,
});
// => { kind: 'effects', standing: 'as-held', value: [{}], cut: {} }

if (gita.kind === 'effect')
  await bina.patient.update({ where: { id: gita.value.id }, data: { name: 'Geeta' } });
await ana.patient.upsert({
  where: { entity: 'p:7' },
  create: { name: 'Gita' },
  update: { name: 'Gita K' },
});
// => { kind: 'refusal', code: 'forked' }
```

The last one is refused because Bina changed a version that had been replaced already, so there are two current ones. Nothing here
picks between them. One `update` settles it, by naming one in `id` and the others in `alsoReplaces`.

- `updateMany` acts on the current versions this device holds that match, so it asks for `asHeld: true`. It writes one new version for
  each, and a fork stays a fork. When one would be refused it writes none. The answer gives the pairs of new and replaced ids, and
  the `cut` it was read from. A version that has not arrived may match as well.
- `upsert` goes by the entity alone. With no version held it creates, with one it updates, and with more it refuses and names them. Two
  devices that have not met can both create. Then both first versions stand, until one update replaces both.
- An entity that was deleted is not brought back by `upsert`: the refusal is `deleted`. To start again, `create`. A redacted first
  version no longer says whom it was about, so there `upsert` creates.
- A concept with a `unique` field has no `upsert`, since a signed choice says who holds the value. Create, then settle it.
- PenLog and the store in memory add a batch whole or not at all. Over your own two tables a long batch takes several statements, so
  give `sqlStore` a runner inside a transaction. Without one, when the database fails midway, `records` has what was written and
  `unwritten` names the versions that were not replaced. Running the same `updateMany` again would also change those already written, if
  they still match.

## The latest versions, once or as they change

A versioned concept also has `latest`: its current versions, from what this device holds. It is a promise and a stream in one.

```ts
const latest = ana.patient.latest({ where: { entity: 'p:9' } });

await latest; // => { standing: 'as-held', value: [] }

const names: string[] = [];
const { unsubscribe } = latest.subscribe((answer) => {
  if (answer.kind === 'response') names.push(...answer.value.map((x) => x.name));
});

const first = await ana.patient.create({ data: { entity: 'p:9', name: 'Asha' } });
if (first.kind !== 'effect') throw new Error('refused');
await ana.patient.update({ where: { id: first.value.id }, data: { name: 'Asha Rai' } });

for await (const answer of latest) if (answer.kind === 'response') break; // the same, in a loop
unsubscribe();
names.at(-1); // => 'Asha Rai'
```

A new version makes the store tell the engine that something changed. The query then runs again and you hear of it only if the answer is
different. When changes come faster than answers, the ones in between are passed over. Libraries that take an observable take it as it is.

A PenLog tells of everything that comes through it: saves here, what it pulls from other devices, redactions, and keys that arrive. What
another program writes to the same file is noticed at the next of these. A store over your own SQL tables tells of nothing, so there you
hear of what this engine writes.

## Two people book one slot

Both bookings are kept. Which one holds the slot is a choice, and it is signed.

```ts
await ana.booking.create({ data: { entity: 'p:1', slot: '09:00' } });
await bina.booking.create({ data: { entity: 'p:2', slot: '09:00' } });

const holder = await ana.booking.findUnique({ where: { slot: '09:00' } });
// => { kind: 'deferral', needs: 'choose', why: 'one of the records claiming this value is chosen' }

if (holder.kind === 'deferral' && holder.needs !== 'records' && holder.proposal)
  for (const signer of ['ana', 'bina']) await engine.commit(signer, holder.proposal);

await bina.booking.findUnique({ where: { slot: '09:00' } });
// => { standing: 'settled', value: { entity: 'p:1', slot: '09:00' }, under: { kind: 'choose' } }
```

## Stock that stays at zero or above

Each entry counts at its place in a signed order. The one that would go below zero is named in
`passedOver`.

```ts
for (const change of [10, -4, -8]) await ana.stock.create({ data: { entity: 'insulin', change } });

const left = { where: { entity: 'insulin' }, _sum: { change: true } } as const;
const unordered = await ana.stock.aggregate(left);
// => { kind: 'deferral', needs: 'order' }

if (unordered.kind === 'deferral' && unordered.needs !== 'records' && unordered.proposal)
  for (const signer of ['ana', 'bina']) await engine.commit(signer, unordered.proposal);

const sum = await ana.stock.aggregate(left);
// => { standing: 'settled', value: { _sum: { change: 6 } }, under: { kind: 'order' } }
```

## Design a schema for records that are only added

- Make a concept for each thing that happened. "The roof was 21 degrees at noon" is a record. The current temperature is a read
  over such records.
- Store the change, and let `_sum` give the total. `stock` above has `change` and no field for what is left.
- Give a new state its own concept, related to what it is about: a `delivery` that names its `order`. "Which orders were
  delivered" is then `some`, which never waits. A `status` field would need a versioned concept.
- Keep `update` for a correction of something that was recorded wrong. The first version stays readable with `versions: 'all'`.
- Make a concept versioned, or give it `delete`, only when it needs that. With either, its live rows wait for a close.
- Leave out `updatedAt`, `deletedAt` and `isActive`. A record has its author and its time, and a later record says the rest.
- To change what a concept holds, begin its next `version`. The earlier records keep the one they were written under.
- Compute from rows with functions that only return a value, and append what they return. A write is one record made of its arguments, and
  the engine is given its time and its `hash`, so the same input gives the same record in a test.

Most questions have a form that later records only add to. `needOf` says which a request is before it is run, so a test can
hold a screen's queries to it:

| A later record can change the answer | It only adds to this one                                          |
| ------------------------------------ | ----------------------------------------------------------------- |
| orders with `none` of a delivery     | orders with `some` delivery, shown beside all orders              |
| exactly how many                     | `_count`, given as `atLeast`                                      |
| the average                          | `_count` and `_sum` of one sign, or the average of a closed month |
| the last ten (`take`)                | all of a day or of an entity, cut to ten on the screen            |

```ts
import { needOf } from '@cosys/prismql';

needOf(schema, { op: 'findMany', concept: 'reading', args: { where: { place: 'home' } } });
// => { standing: 'free' }
needOf(schema, { op: 'aggregate', concept: 'reading', args: { _avg: { glucose: true } } });
// => { standing: 'commitment', kind: 'close', why: 'an average moves both ways' }
```

Where the answer has to be exact, close a period or an entity, and ask `under` that close.

## Delete at a request

A record is ended because somebody asked for it, on administrative or legal grounds, and that request is a record too. Name its
concept in `delete`. `deletionRequest` is one to start with. A concept of your own needs `asks: true` and a field `basis` with those
two values.

A request covers the records whose ids it lists in `asks`, and no other. For a person who wants everything about them deleted, write
`asks: 'everything'`: it covers every record about that entity, up to the time of the request. One that lists nothing is refused.

```ts
import { deletionRequest, memoryStore } from '@cosys/prismql';

const clinic = defineSchema({
  ...schema,
  visit: {
    concept: { ...about, name: 'visit', archetype: 'categorical' },
    fields: { note: { type: 'string' } },
    delete: 'deletionRequest',
    seal,
  },
  deletionRequest: { ...deletionRequest, seal },
});
const records = new Engine({
  schema: clinic,
  store: memoryStore(),
  access: { may: () => true },
  hash: (text) => sha256Hex(new TextEncoder().encode(text)),
  now: () => (clock += 1),
  authentic: () => true,
});
const desk = clientOf(records, 'ana');

const visit = await desk.visit.create({
  data: { entity: 'p:1', note: 'Entered for the wrong person' },
});
if (visit.kind !== 'effect') throw new Error('refused');
const request = await desk.deletionRequest.create({
  data: {
    entity: 'p:1',
    basis: 'administrative',
    reason: 'Entered for the wrong person',
    asks: [visit.value.id],
  },
});
if (request.kind !== 'effect') throw new Error('refused');

await desk.visit.delete({ where: { id: visit.value.id }, request: request.value.id }); // => { kind: 'effect' }
await desk.visit.findMany({ asHeld: true }); // => { standing: 'as-held', value: [] }
```

The request has to be about the same entity. Where the deletion arrives on a device before its request, the record stays in view
until the request comes. Once ended by someone who may write about it, it stays so, also when the request or the deletion is redacted later. Decide in `access`, and in a log's door, who may write a request and on which basis.

What a record asked for, ended or replaced stays readable when it is redacted, but not whom it was about. So a redacted request,
deletion or newer version counts only for the records that its author may write about. The answer then lists it in `closed`, also an
exact one, since it takes the record at its word. Let the log's door refuse what `access` would, so that nothing counts while it is
open and not afterwards.

Over PenLog, `delete` is always a name, and the log refuses a record that ends another without naming a request, also one that was sent.
Over your own two tables `delete: true` ends a record without one. In both, what was ended is still held and `versions: 'all'` shows it. To take away what
a record said, [redact it](../penlog/README.md#redact).

## Access

A read is a filter on what the key may read, so a guest sees one patient's readings.

```ts
await clientOf(engine, 'guest').reading.findMany({});
// => { standing: 'settled', value: [{ entity: 'p:2', glucose: 95 }] }
```

## In Prisma's or Drizzle's own JSON

`syntaxOf` takes a query as Prisma or Drizzle has it in JSON. A field the schema lacks is a compile error
that names it, and the answer is typed.

```ts
import { syntaxOf } from '@cosys/prismql';

const say = syntaxOf(engine, 'ana');

await say.prisma({
  reading: {
    findMany: {
      where: { glucose: { gte: 180 }, patient: { name: 'Asha' } },
      select: { glucose: true, patient: { select: { name: true } } },
    },
  },
});
// => { standing: 'settled', value: [{ glucose: 190, patient: { name: 'Asha' } }] }

await say.drizzle({
  reading: { findMany: { columns: { glucose: true }, where: { place: 'clinic' } } },
});
// => { standing: 'settled', value: [{ glucose: 95 }] }

await say.drizzle({
  reading: { select: { fields: { at: 'place', n: { count: true } }, groupBy: ['place'] } },
});
// => { standing: 'settled', value: [{ at: 'clinic', n: { atLeast: 1 } }, { at: 'home', n: { atLeast: 2 } }] }
```

Beside the query go PrismQL's own options: `asHeld`, `under`, `versions` and `asOf`. For JSON known only at run
time, `requestOf(schema, syntax, json)` gives the request it means.

Each is a part of its library, and what is left out is refused by name:

| Syntax  | Read here                                                                                                                                                                                                                                                                                              |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Prisma  | the operations above with `updateMany` and `upsert`, `findFirst`, `count`, `null`, `is`, `isNot`, and `select` inside a relation                                                                                                                                                                       |
| Drizzle | `findMany` and `findFirst` with `where`, `columns`, `with`, `orderBy`, `limit`; `select` with `fields`, folds and `groupBy`; `$count`; `insert`, with `onConflictDoUpdate` on `entity` as `upsert`; `update` of one record by its id, or by a filter as `updateMany`; `delete` of one record by its id |

- An answer is PrismQL's: a count is `{ atLeast: 2 }`, and a query that needs a commitment waits for it.
- Drizzle's conditions mean what they mean in SQL, so `{ drift: { ne: 2 } }` passes over a record with no
  `drift`. In Prisma's words `not` keeps it, as in the rest of PrismQL.

## In TypeQL

TypeQL is text, and PenLog's Rust engine answers it. Here a text is only checked for being well formed: closed
strings and brackets, no clause that writes, and a value for each name in its `given`.

```js
import { typeqlOf } from '@cosys/prismql';

// Yours: what reaches the engine, here a Tauri command.
const ask = typeqlOf({ typeql: (_key, question) => invoke('typeql', { question }) }, 'ana');

await ask(
  `given $floor: double;
   match $r isa reading, has glucose $g, links (patient: $p); $p has name $name; $g >= $floor;
   select $name, $g;`,
  { floor: 180 },
);
// => { standing: 'settled', value: [{ name: 'Asha', g: 190 }], without: [], unseen: [] }
```

On the other side, `Facts::seen_by` takes in only the records that key may read, and `Facts::answer` gives the JSON.
Prove the key there, and never take the one a page sent. Rows are not typed, and a record in one is its id.
`as-held` says that a later record could take a row back. A misspelt name does not fail: it comes back in `unseen`.

## Over HTTP

`httpHandler` takes a `Request` and gives a `Response`: `POST /<concept>/<operation>` with the arguments
as the body. The body of every answer is the engine's outcome: 200 for an answer, 201 for a record
appended, 409 when it waits for a commitment. `openApi` gives an OpenAPI 3.1 document with a JSON Schema
for each operation, to generate a client from in another language.

```ts
import { httpHandler, openApi } from '@cosys/prismql';

const serve = httpHandler(engine, {
  base: '/api',
  keyOf: (request) => request.headers.get('x-key'), // prove the key here; null is a 401
});

const response = await serve(
  new Request('https://clinic.example/api/reading/aggregate', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-key': 'ana' },
    body: JSON.stringify(average),
  }),
);
response.status; // => 409
await response.json(); // => { kind: 'deferral', needs: 'close', why: 'an average moves both ways' }

const document = openApi(schema, { title: 'Clinic', version: '1' });
document.openapi; // => '3.1.0'
```

## Backends

Create the tables with the statements of `ledgerSql(dialect)`, in a migration of your own, then give
`sqlStore` a runner:

| Database                     | `run`                                                        |
| ---------------------------- | ------------------------------------------------------------ |
| Drizzle, SQLite or Postgres  | `drizzleRunner(db, sql)`, with `sql` from your `drizzle-orm` |
| Prisma 7, SQLite or Postgres | `prismaRunner(prisma)`                                       |
| Prisma 8, Postgres           | `prisma8Runner(db)`                                          |
| another driver               | your own `async (text, params, columns) => rows`             |

The engine keeps what it read until the store says that something changed. A store of your own says so in `mark`, and is read whole each
time without it.

To keep the records encrypted, signed and synced, give the engine a log of `@cosys/penlog` as its `store`, just as `PenLog.open`
returns it. In a sealed log each record that is created is sealed first, and `contentOf(schema)` is the log's door.

Run `storeLaws` from `@cosys/prismql/testing` on a new one.

`npx vitest run packages/prismql` runs the tests from the root of the repository: the language, the engine, and SQLite through Drizzle.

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
