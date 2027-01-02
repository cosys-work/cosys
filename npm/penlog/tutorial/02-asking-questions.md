# 2. Asking questions

Some answers stay true whatever arrives later, and some do not. "Sensor 1 has gone above 20 degrees" stays true. "The average is 20.5" does not. On devices that are offline something can always arrive later, so PenLog tells you which sort of answer you have.

```ts
import { generateSigningKey } from '@cosys/crypto';
import { versioned } from '@cosys/meta';
import { kind, kindsOf, memoryEngine, memoryVault, PenLog, records, signerOf } from '@cosys/penlog';
import { z } from 'zod';

const Reading = kind('reading@1', {
  body: z.object({ degrees: z.number(), place: z.string() }),
  archetype: versioned('categorical'),
  samples: [{ degrees: 21.5, place: 'roof' }, {}],
});

// A log in memory, which is good for tests.
const log = await PenLog.open({
  engine: memoryEngine(),
  vault: memoryVault(),
  signer: signerOf(generateSigningKey()),
  door: () => null,
  ...kindsOf([Reading]),
});
const readings = records(log, Reading);
const minute = 60_000;
await readings.addAll([
  { entity: 'sensor:1', stamp: 1 * minute, body: { degrees: 21, place: 'roof' } },
  { entity: 'sensor:1', stamp: 2 * minute, body: { degrees: 23, place: 'roof' } },
  { entity: 'sensor:2', stamp: 3 * minute, body: { degrees: 16, place: 'cellar' } },
]);
```

## Settled and as held

```ts
import { buckets, containing, means } from '@cosys/penlog';

const onRoof = await containing(log, 'reading@1', { place: 'roof' });
onRoof.standing; // => 'settled'
onRoof.value.length; // => 2

const daily = { concept: 'reading@1', path: 'degrees', every: 1440 * minute };

const average = await means(log, daily);
average.standing; // => 'as-held'
average.value; // => [{ count: 3, mean: 20 }]
```

Act on a `settled` answer at once. Show an `as-held` one, and say what it rests on: its `cut` names the set of records it was read from.

The lowest, the highest and the count are between the two. They can move, and only one way. So PenLog gives them as settled bounds.

```ts
await buckets(log, daily);
// => { standing: 'settled', value: [{ count: 3, least: 16, greatest: 23 }] }
```

The lowest was at most 16, and will stay so.

## As it was

Each change moves the log's `point`. Keep one, and you can read the log as it was there.

```ts
const point = await log.point();
await readings.replace({ entity: 'sensor:1', stamp: 9 * minute, body: { degrees: 19, place: 'roof' } });

(await readings.latest('sensor:1')).value?.body.degrees; // => 19
(await readings.latest('sensor:1', { at: point })).value?.body.degrees; // => 23
(await readings.latest('sensor:1', { asOf: 5 * minute })).value?.body.degrees; // => 23
```

`at` is what this device had then. Use it to show what somebody saw. `asOf` is what was in force at a time by all that is known now, so a correction that came late counts.

`latestSince(point)` names only what changed, which is the quickest way to bring a list up to date after a start.

```ts
const changed = await readings.latestSince(point);
[...changed.entities.keys()]; // => ['sensor:1']
```

## In SQL

With `@cosys/datafusion`, a native addon, you can ask in SQL. PenLog looks at the plan of the query before it reads anything, and says whether the answer can change.

```js
await sql.ask('select id from reading where degrees > 20'); // settled
await sql.ask('select avg(degrees) a from reading'); // waits, and says why
await sql.ask('select avg(degrees) a from reading', { asHeld: true }); // today's figure
```

A question that waits is no error and no empty answer. Show that it waits, or ask with `asHeld`. [SQL](../README.md#sql) in the README has the tables, and how people can agree on a close so that December's figure is final.

## Which call for what

| You want                                 | Call                                  | Standing |
| ---------------------------------------- | ------------------------------------- | -------- |
| the latest of one thing                  | `records().latest`                    | as held  |
| every version of it                      | `records().history`                   | settled  |
| records that hold a value                | `containing`                          | settled  |
| lowest, highest, count over time         | `buckets`                             | settled  |
| averages and percentiles                 | `means`, `windows`                    | as held  |
| the nearest notes by meaning             | `similar`, `nearest`                  | as held  |
| all notes this close                     | `alike`, `within`                     | settled  |
| what a record leads to                   | `LogGraph`                            | settled  |
| a flat table of the latest, for a report | `flatFrontier`, `exported`            | as held  |
| anything else                            | `Sql`, or `VersionedTables` in SQLite | it says  |

## Try it

Ask which readings are of the cellar, and whether the answer can change.

<details><summary>Answer</summary>

```ts
const cellar = await containing(log, 'reading@1', { place: 'cellar' });
[cellar.value.length, cellar.standing]; // => [1, 'settled']
```

A new reading from the cellar can be added to it. None that is there will be taken away, unless it is erased, and then the answer names it in `redacted`.

</details>

Next: [Two devices](03-two-devices.md)
