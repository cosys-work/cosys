# 4. SQL and tables

There are two ways to ask with SQL. Tables of versions are ordinary SQLite tables that follow the database, for screens and for anything that
speaks SQL. `Sql` asks the records themselves, and says of each answer whether it can still change.

| You want                                                          | Use               |
| ----------------------------------------------------------------- | ----------------- |
| a list for a screen, sorted and filtered, many times a minute     | `VersionedTables` |
| the same, typed, with Drizzle or Prisma                           | `versionedReads`  |
| to know whether an answer is final, or which records it came from | `Sql`             |

## Tables of versions

```ts
import { generateSigningKey } from '@cosys/crypto';
import {
  InQ,
  kind,
  kindsOf,
  memoryEngine,
  memoryVault,
  records,
  signerOf,
  VersionedTables,
  type RowRunner,
} from '@cosys/inq';
import Database from 'better-sqlite3';
import { z } from 'zod';

const Order = kind('order@1', {
  body: z.object({ buyer: z.string(), rupees: z.int(), paid: z.boolean() }),
  samples: [{ buyer: 'ana', rupees: 250, paid: false }, { buyer: 'ana' }],
});
const db = await InQ.open({
  engine: memoryEngine(),
  vault: memoryVault(),
  signer: signerOf(generateSigningKey()),
  door: () => null,
  ...kindsOf([Order]),
});
const orders = records(db, Order);
await orders.add({ entity: 'o:1', stamp: 1, body: { buyer: 'ana', rupees: 250, paid: false } });
await orders.add({ entity: 'o:2', stamp: 2, body: { buyer: 'bina', rupees: 90, paid: true } });

const runOn =
  (file: Database.Database): RowRunner =>
  async (text, params) => {
    const s = file.prepare(text);
    if (s.reader) return s.all(...params) as Record<string, unknown>[];
    s.run(...params);
    return [];
  };
const file = new Database(':memory:'); // in an app a file of its own, encrypted with SQLCipher
const tables = new VersionedTables({
  log: db,
  run: runOn(file),
  tables: {
    orders: {
      concept: 'order@1',
      columns: {
        buyer: { path: 'buyer', type: 'text' },
        rupees: { path: 'rupees', type: 'int' },
        paid: { path: 'paid', type: 'bool' },
      },
      foundBy: [['buyer'], ['paid', 'rupees']], // an index for each
    },
  },
});
await tables.follow();

file.prepare('select entity, rupees from orders where not paid').all();
// => [{ entity: 'o:1', rupees: 250 }]
```

Call `follow()` once at the start and after every write. `onChange` tells when:

```ts
const stop = db.onChange(() => void tables.follow());
await orders.replace({ entity: 'o:1', stamp: 5, body: { buyer: 'ana', rupees: 250, paid: true } });
await tables.follow();
file.prepare('select count(*) n from orders where not paid').get(); // => { n: 0 }
stop();
```

`orders` has the versions in force, and `orders_versions` all of them. This is how things stood at stamp 3:

```ts
const then = 'stamp <= 3 and (replaced_at is null or replaced_at > 3)';
file.prepare(`select entity, paid from orders_versions where ${then} order by entity`).all();
// => [{ entity: 'o:1', paid: 0 }, { entity: 'o:2', paid: 1 }]
```

- Each row also has `id`, `entity`, `author`, `stamp`, `replaced_at`, and `doubted`, which is 1 when a record that is closed here says it replaces this one.
- The rows are only read. Write through `records`.
- What was forgotten leaves the file at the next `follow()`.
- The file holds content in the open, so encrypt it. It can be deleted at any time and is made again.

## With Drizzle

A schema of PrismQL names the concepts once, and gives typed tables. The names of the fields are those in the body:

```ts
import { versionedReads } from '@cosys/inq';
import { drizzleWith } from '@cosys/inq/drizzle';
import { defineSchema } from '@cosys/prismql';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as sqlite from 'drizzle-orm/sqlite-core';

const schema = defineSchema({
  order: {
    concept: { name: 'order', version: 1, metatype: 'organisational', archetype: 'categorical' },
    fields: { buyer: { type: 'string' }, rupees: { type: 'number' }, paid: { type: 'boolean' } },
  },
});
const second = new Database(':memory:');
const reads = versionedReads({
  log: db,
  run: runOn(second),
  schema,
  offers: { drizzle: drizzleWith(sqlite) },
});
await reads.follow();

const { order } = reads.drizzle;
drizzle(second).select({ buyer: order.buyer }).from(order).where(eq(order.rupees, 90)).all();
// => [{ buyer: 'bina' }]
```

`orderVersions` beside `order` has every version, with `replacedAt`. Install `drizzle-orm` and `@cosys/prismql` for this. InQ loads neither by itself.

## With Prisma

Prisma makes its client from a schema file, so write that part of the file first:

```js
import { writeFileSync } from 'node:fs';
import { prismaViews, prismaWith } from '@cosys/inq/prisma';

writeFileSync('prisma/inq.prisma', prismaViews(schema)); // then `prisma generate`

const reads = versionedReads({ log: db, run, schema, offers: { prisma: prismaWith(client) } });
await reads.prisma.order.findMany({ where: { doubted: false, rupees: { gt: 100 } } });
```

The generator needs `previewFeatures = ["views"]`. A `stamp` is a `BigInt` there. Your client opens the file by itself, so give its adapter the key if the file is encrypted.

## SQL that knows what can change

`Sql` needs an engine for plans, such as [`@cosys/datafusion`](https://www.npmjs.com/package/@cosys/datafusion), a native addon for Node:

```js
import { loadDataFusion } from '@cosys/datafusion';
import { Sql } from '@cosys/inq';

const sql = new Sql({
  log: db,
  engine: loadDataFusion(process.env), // null where there is no addon for this computer
  tables: {
    orders: {
      concept: 'order@1',
      columns: {
        id: { path: '@id', type: 'text' },
        entity: { path: '@entity', type: 'text' },
        buyer: { path: 'buyer', type: 'text' },
        rupees: { path: 'rupees', type: 'int' },
      },
    },
  },
});
await sql.ready(); // when the app opens, so that the first question does not wait

await sql.ask('select id from orders where rupees > 100');
// { kind: 'response', standing: 'settled', rows: [..] }
await sql.ask('select avg(rupees) a from orders');
// { kind: 'deferral', needs: 'close', why: .. }: a later record would change it
await sql.ask('select avg(rupees) a from orders', { asHeld: true });
// { kind: 'response', standing: 'as-held', rows: [..], cut: .. }
```

Look at `kind` first. Text that is no SQL throws.

| `kind`       | What it means                                                                              |
| ------------ | ------------------------------------------------------------------------------------------ |
| `'response'` | There are rows. `standing` says whether they stay.                                         |
| `'deferral'` | A later record could change the answer. Ask with `{ asHeld: true }` for the answer so far. |
| `'refusal'`  | The question cannot be asked, and `reason` says why.                                       |

Selecting, joining, union and `distinct` are settled. So are `count`, `min` and `max`, as bounds: "at least 12" stays true. `sum`, `avg`, `limit`, outer joins and windows
need `asHeld`. `sql.judge(query)` tells without reading a record.

- A row of a table is a record, old versions too. `frontier: 'head'` on a table leaves the latest of each entity, and `merged` gives a row for each entity with what its
  records [come to](03-merging.md#records-that-merge). Such tables are asked `asHeld`. Where `merged` is made
  with `parts`, name every field of the body in it.
- A column is `text`, `int`, `real` or `bool`. Its path goes into the body, or is `@id`, `@entity`, `@author`, `@stamp` or `@ref.<role>`.
- `given: { hits }` adds what `nearest` or `within` found as a table, with `id` and `distance`.

## Where a row comes from

`why` names a least set of records that gives one row, and `derive` every way to each row:

```js
import { COUNTED, levelOf, MIN_SUM, readAs, SETS, trusting } from '@cosys/inq';

await sql.why('select buyer from orders where rupees > 100', { buyer: 'ana' });
// { kind: 'response', records: [..], authors: [..] }

const found = await sql.derive('select distinct buyer from orders where rupees > 50');
if (found.kind === 'response') {
  readAs(found, COUNTED); // in how many ways: [{ row, worth: 2 }, ..]
  readAs(found, SETS); // each least set of records that is enough
  readAs(found, trusting([ana])); // whether the row is there for who takes only what ana wrote
  readAs(found, { ring: MIN_SUM, of: (record) => costOf(record) }); // the cheapest way
  levelOf(found, ['open', 'team', 'closed'], (record) => levelOfRecord(record)); // how closed each row is
}
```

`levelOf` says how closed a row is, and keeps nobody from reading it. `derive` refuses more than 1,000 ways, unless `most` says otherwise, and a condition on a total such as `having count(*) >= 3`.
