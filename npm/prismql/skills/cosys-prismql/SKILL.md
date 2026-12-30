---
name: cosys-prismql
description: Write code with @cosys/prismql, Prisma-style typed queries over append-only signed records with Drizzle, Prisma or any SQL database. Use when defining a PrismQL schema, reading or writing through clientOf or the Engine, handling a deferral or an as-held answer, writing a query as Prisma's or Drizzle's JSON or as TypeQL text, adding a backend, or serving the operations over HTTP.
---

# @cosys/prismql

The operation names are Prisma's. The answers are not: records are only ever appended, and an answer
that a later record could change waits for a signed commitment. Read the outcome before the value.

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

For another database change `run`, and create the tables with `ledgerSql(dialect)` in a migration:

| Database                     | `run`                                                        |
| ---------------------------- | ------------------------------------------------------------ |
| Drizzle, SQLite or Postgres  | `drizzleRunner(db, sql)`, with `sql` from your `drizzle-orm` |
| Prisma 7, SQLite or Postgres | `prismaRunner(prisma)`                                       |
| Prisma 8, Postgres           | `prisma8Runner(db)`                                          |
| another driver               | your own `async (text, params, columns) => rows`             |

## Outcomes

| `kind`                            | Meaning                                                       | Do                                              |
| --------------------------------- | ------------------------------------------------------------- | ----------------------------------------------- |
| `response`, `standing: 'settled'` | no later record takes it back                                 | use `value`                                     |
| `response`, `standing: 'as-held'` | true of the records in `cut`, may change                      | use `value`, and show that it is provisional    |
| `effect`                          | a record was appended                                         | use `value`; `awaits` names what settles it     |
| `deferral`, `needs: 'records'`    | a commitment counts, and some of its records are missing here | fetch `missing`, `engine.admit` them, ask again |
| `deferral`, any other `needs`     | it waits for `close`, `choose` or `order`                     | give `proposal` to the signers                  |
| `refusal`                         | `code` and `reason` say why                                   | show or fix it; asking again changes nothing    |

## Which reads wait

- `findMany` on a concept that is not versioned and has no `delete`, `findUnique` by `id`, and anything with
  `versions: 'all'` are free. So are `_count`, `_min`, `_max` and a `_sum` of one sign, given as
  `{ atLeast }` or `{ atMost }`.
- `_avg`, `take`, `none`, `every`, `NOT` over a relation, and live reads of a concept that is
  versioned or allows `delete` wait for a `close`, or take `asHeld: true`.
- `findUnique` by a unique field waits for a `choose`. The sum of a `bound` field waits for an `order`.
- A versioned concept has `latest`: its current versions, from what this device holds. `await` it for one answer. For a
  screen, `subscribe` or loop over it with `for await`, and it answers again when they change. Never poll `findMany`.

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

## In an encrypted log

An open log of `@cosys/penlog` is a store as it is, plain or sealed. In a sealed one each record is encrypted and signed:

```ts
import { generateSigningKey } from '@cosys/crypto';
import { memoryEngine, memoryVault, PenLog, signerOf } from '@cosys/penlog';
import { contentOf } from '@cosys/prismql';

const signer = signerOf(generateSigningKey());
const log = await PenLog.open({
  engine: memoryEngine(), // a file in a real program, and the vault in another
  vault: memoryVault(),
  signer,
  door: (r) => (r.author === signer.author ? null : 'not on the roll'),
  content: contentOf(schema), // the schema reads what is in each record
});
const sealed = new Engine({
  schema,
  store: log,
  access: { may: () => true }, // or tupleAccess(log, rules), for grants kept in a log
  hash: (text) => sha256Hex(new TextEncoder().encode(text)),
  now: Date.now,
  authentic: () => true, // the log checks signatures itself
});
const mine = clientOf(sealed, signer.author); // the log writes for its own signer alone
(await mine.patient.create({ data: { entity: 'p:9', name: 'Gita' } })).kind; // => 'effect'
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

## Rules

- Write the question so that later records only add to its answer: `some`, `versions: 'all'`, `_count` and `_max` as bounds. Check with
  `needOf(schema, request)`, which gives `{ standing: 'free' }`. Close a period only where the answer must be exact.
- Design for records that are only added. One concept for each thing that happened, a change instead of a total, a new related
  concept instead of a `status` field, and no `updatedAt` or `deletedAt`. Make a concept `versioned`, and give it `delete`, only when it is needed. See
  [the README](../../README.md#design-a-schema-for-records-that-are-only-added).
- A delete answers a request on an administrative or legal basis: `delete: 'deletionRequest'` in the model, and
  `delete({ where: { id }, request })`. The request covers the ids in its `asks`, or everything about its entity with
  `asks: 'everything'`, which you write only when the person said so in those terms. PenLog refuses any other. Never write the request yourself to get a delete through: a person
  who may ask for it does. See [the README](../../README.md#delete-at-a-request).
- Show `closed` with an answer that has it: redacted records that ended or replaced one of its rows, taken at their word.
- Never turn a deferral into an empty result or a zero. Show that it waits, or ask with `asHeld`.
- `update`, `updateMany`, `upsert` and `latest` exist only for a concept whose archetype is `versioned(...)`, from `@cosys/meta`. There is no
  `update: true`. Each write adds a new version, and the past ones stay.
- `updateMany({ where, data, asHeld: true })` writes a new version of each current one held here that matches, or none when one would
  be refused. Never report it as "all changed": say how many, and that it is what this device held.
- `upsert({ where: { entity }, create, update })` refuses with `forked` when there are two current versions. Show them to a person, then
  `update({ where: { id, alsoReplaces }, data })`. Never pick one yourself. It refuses with `deleted` where the entity was deleted, and it
  is not there for a concept with a `unique` field.
- There is no `deleteMany`, `findFirst` or `count`; the refusal names what to use instead.
- A bounded sum is read whole, for one entity: `where: { entity }` and nothing else.
- A concept with `unique` or `bound` needs a `seal`, and a seal needs more than half of its signers.
- Write no SQL against the two tables. Their triggers refuse a change or a delete.
- A read is judged at the present, so `asOf` never brings back access that has ended.
- Records from other devices reach a sealed log through its `pull`, and `admit` is refused there.
- A record that this device cannot open is shown to nobody, whatever `access` says.
- A new backend is a `SqlRunner`. Hold it to `storeLaws` from `@cosys/prismql/testing`.

More: [README](../../README.md).
