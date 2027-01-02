# 2. Asking

An answer says in `standing` how far to trust it:

- **`settled`**: no later record takes it back. More may be added to it.
- **`as-held`**: right for what this device holds now. Another record can change it. `cut` names what it was read from.

"Which readings were above 30" is settled, since a reading that arrives late adds to the list and removes nothing. "The average" is as held. A screen
that says "so far" under an `as-held` number tells the truth. Forgetting a record is the one thing that takes something out of a settled answer, and the
record is then named in `redacted`.

```ts
import { generateSigningKey } from '@cosys/crypto';
import { InQ, kind, kindsOf, memoryEngine, memoryVault, records, signerOf } from '@cosys/inq';
import { z } from 'zod';

const Reading = kind('reading@1', {
  body: z.object({ degrees: z.number(), place: z.string(), at: z.array(z.number()).length(2) }),
  samples: [{ degrees: 20.5, place: 'roof', at: [0, 0] }, { degrees: 'warm' }],
  shape: { at: { cells: 'f32', size: 2 } }, // packed, so that searches are quick
});
const db = await InQ.open({
  engine: memoryEngine(),
  vault: memoryVault(),
  signer: signerOf(generateSigningKey()),
  door: () => null,
  ...kindsOf([Reading]),
});
const readings = records(db, Reading);
const [a = '', b = '', c = ''] = await readings.addAll([
  { entity: 'sensor:1', stamp: 1, body: { degrees: 11, place: 'roof', at: [0, 1] } },
  { entity: 'sensor:1', stamp: 12, body: { degrees: 19, place: 'roof', at: [0, 1] } },
  { entity: 'sensor:2', stamp: 14, body: { degrees: 31, place: 'hall', at: [3, 1] } },
]);
```

## By value

```ts
import { containing } from '@cosys/inq';

const onRoof = await containing(db, 'reading@1', { place: 'roof' });
onRoof.standing; // => 'settled'
onRoof.value.map((r) => r.id).sort(); // => [a, b].sort()

await db.scan({ concepts: ['reading@1'], ranges: { degrees: [15, null] } }); // from 15 up
(await readings.all({ entity: 'sensor:1', from: 10, where: { place: 'roof' } })).value.length; // => 1
```

`containing` finds every record whose body holds the pattern, at any depth. It gives a raw record, where `records` gives it the type of its kind.
Both read old versions too: use `latest` or a [table](04-sql.md) for what is in force.

## Over time

```ts
import { buckets, latest, means, points } from '@cosys/inq';

const series = { concept: 'reading@1', path: 'degrees', every: 10 };
(await points(db, { ...series, entity: 'sensor:1' })).value.map((p) => p.value); // => [11, 19]
(await buckets(db, series)).value;
// => [{ at: 0, count: 1, least: 11, greatest: 11 }, { at: 10, count: 2, least: 19, greatest: 31 }]
(await means(db, series)).standing; // => 'as-held'
(await latest(db, series)).value.map((p) => p.value); // => [19, 31]
```

- `every` is the length of a bucket in the units of the stamps: `86_400_000` for a day.
- `offset` is how far local time is ahead of the stamps, so that a day begins at local midnight. For Kathmandu that is `20_700_000`.
- `current: true` on `means` and `latest` leaves out readings that were corrected.

For a signal with many numbers a second, save a list in one record, and say in `step` how far apart the numbers are. Every reader of a series takes such
records and single numbers alike.

## By vector

Any list of numbers in a body can be searched by distance, such as an embedding from your model:

```ts
import { nearest, within } from '@cosys/inq';

const near = { concept: 'reading@1', path: 'at', to: [0, 1] };
(await nearest(db, { ...near, to: [3, 0], k: 1 })).value; // => [{ id: c, distance: 1 }]
(await within(db, { ...near, distance: 0.5 })).value.map((h) => h.id).sort(); // => [a, b].sort()
```

`metric` is `'l2'` unless you say `'cosine'` or `'dot'`. Every vector is measured. For very many, `measure: 500` on `nearest` guesses first and measures the
likeliest 500, and may miss one. Give the field a `shape` in its kind, or a search is slow.

## Along links

`paths` starts at one place and says what every place that can be reached is worth:

```ts
import { paths, ROUTE, SHORTEST, WHY } from '@cosys/inq';

const Road = kind('road@1', {
  body: z.object({ from: z.string(), to: z.string(), km: z.number() }),
  samples: [{ from: 'x', to: 'y', km: 4 }],
});
const map = await InQ.open({
  engine: memoryEngine(),
  vault: memoryVault(),
  signer: signerOf(generateSigningKey()),
  door: () => null,
  ...kindsOf([Road]),
});
const [xy = '', yz = ''] = await records(map, Road).addAll([
  { entity: 'r1', stamp: 1, body: { from: 'x', to: 'y', km: 4 } },
  { entity: 'r2', stamp: 2, body: { from: 'y', to: 'z', km: 3 } },
  { entity: 'r3', stamp: 3, body: { from: 'x', to: 'z', km: 9 } },
]);

const along = { concept: 'road@1', from: 'from', to: 'to', weight: 'km' };
(await paths(map, { from: 'x', along, worth: SHORTEST })).value.get('z'); // => 7
(await paths(map, { from: 'x', along, worth: ROUTE })).value.get('z'); // => { length: 7, records: [xy, yz] }
(await paths(map, { from: 'x', along, worth: WHY })).value.get('z')?.length; // => 2
```

An end is a path in the body, or `@id`, `@entity`, or `@ref.<role>` for the record named in that role. The worth is one of these:

| Worth      | What it gives for each place                                    |
| ---------- | --------------------------------------------------------------- |
| `REACHED`  | whether there is a way                                          |
| `SHORTEST` | the length of the shortest way                                  |
| `ROUTE`    | that way, with the records that say each step                   |
| `WIDEST`   | the narrowest link of the widest way                            |
| `TOTAL`    | how many ways there are, or the products of their weights added |
| `WHY`      | each least set of records that is enough                        |

`most` limits how many links a way has. Give `along` a list for links of several kinds.

## A report

`flatFrontier` is the latest version of every entity as one flat table, and `exported` the same as a file:

```ts
import { csvOf, exported, flatFrontier } from '@cosys/inq';

const report = await flatFrontier(db, { concept: 'reading@1' });
report.value.rows.length; // => 2
csvOf(report.value).split(',')[0]; // => '_entity'
const file = await exported(db, { concept: 'reading@1', asOf: 20 }, 'csv'); // or 'parquet'
file.value.name.endsWith('.csv'); // => true
```

`_tips` above 1 in a row says that the entity has records that do not replace each other: readings, as here, or changes that two people made [apart](03-merging.md). `frontier: 'tips'` gives a
row for each of them. The same records always make the same file, under the same name. A text that a
spreadsheet would run as a formula gets a `'` in front of it.

## As of a point

Every reader takes the past of a database in place of the database:

```ts
const point = await db.snapshot('end of the month');
await readings.add({
  entity: 'sensor:1',
  stamp: 15,
  body: { degrees: 12, place: 'roof', at: [0, 1] },
});

const past = await db.asOf(point);
(await containing(past, 'reading@1', { place: 'roof' })).value.length; // => 2
(await containing(db, 'reading@1', { place: 'roof' })).value.length; // => 3
```

A snapshot is a name for a point, and copies nothing. What was forgotten since is closed in it too.
