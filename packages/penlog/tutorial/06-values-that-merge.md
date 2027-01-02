# 6. Values that merge

Some records replace each other. Others add up: visits to a park, offers for a bicycle, tags on a photo. Say which it is, and every device that holds the same records works out the same value, in whatever order they came.

```ts
import { generateSigningKey } from '@cosys/crypto';
import { product, versioned } from '@cosys/meta';
import {
  diffRecords,
  kind,
  kindsOf,
  memoryEngine,
  memoryVault,
  PenLog,
  records,
  signerOf,
  withDiffs,
} from '@cosys/penlog';
import { z } from 'zod';

const Visits = kind('visits@1', {
  body: z.object({ count: z.int(), tags: z.array(z.string()) }),
  archetype: product({ count: 'monoidal', tags: 'algebraic' }),
  samples: [{ count: 1, tags: ['quiet'] }, {}],
});
const Offer = kind('offer@1', {
  body: z.object({ rupees: z.int(), taken: z.boolean() }),
  archetype: product({ rupees: 'least', taken: 'any' }),
  samples: [{ rupees: 500, taken: false }, {}],
});
const Scan = withDiffs(
  kind('scan@1', {
    body: z.object({ name: z.string(), v: z.array(z.number()) }),
    archetype: versioned('categorical'),
    samples: [{ name: 'roof', v: [1, 2] }, {}],
  }),
);
const log = await PenLog.open({
  engine: memoryEngine(),
  vault: memoryVault(),
  signer: signerOf(generateSigningKey()),
  door: () => null,
  ...kindsOf([Visits, Offer, Scan]),
});
```

## Ask for the value

```ts
const visits = records(log, Visits);
await visits.add({ entity: 'park:1', stamp: 1, body: { count: 2, tags: ['quiet'] } });
await visits.add({ entity: 'park:1', stamp: 2, body: { count: 3, tags: ['old', 'quiet'] } });
(await visits.value('park:1')).value; // => { count: 5, tags: ['quiet', 'old'] }

const offers = records(log, Offer);
await offers.add({ entity: 'bicycle', stamp: 1, body: { rupees: 9000, taken: false } });
await offers.add({ entity: 'bicycle', stamp: 2, body: { rupees: 8500, taken: true } });
await offers.add({ entity: 'bicycle', stamp: 3, body: { rupees: 8800, taken: false } });
(await offers.value('bicycle')).value; // => { rupees: 8500, taken: true }
```

The value is `as-held`, since the next record may change it. It is worked out on each device and never sent. So nobody has to trust anybody's sum, and when a record is erased it leaves the sum as well.

## Choose the archetype

| Records that                                            | Archetype                        | The value                        |
| ------------------------------------------------------- | -------------------------------- | -------------------------------- |
| count something, each once                              | `monoidal`                       | the sum                          |
| collect, or only ever rise                              | `algebraic`                      | the union, or the greatest       |
| look for the lowest                                     | `least`                          | the least                        |
| are done when one says so, or only when all do          | `any`, `every`                   | true or false                    |
| compete by a number                                     | `ranked`                         | the body with the highest `rank` |
| are measurements or statements of their own             | `numerical`, `categorical`       | all of them, in order            |
| matter only for a while, such as "is typing"            | `ephemeral`                      | the last one                     |
| are corrected                                           | `versioned(…)`                   | the latest version               |
| have parts that differ in this                          | `product({ … })`                 | each part by its own             |

Two traps. A sum counts every record, so a visit that is saved twice counts twice: give each visit one record. And a union never shrinks, so to take a tag away, redact the record that brought it or use versions.

Only a kind with versions has `replace`:

```ts
await visits.replace({ entity: 'park:1', body: { count: 1, tags: [] } }); // throws PenError
```

## A large record that changes a little

A long text or a list of thousands of numbers repeats itself with every version. `withDiffs` lets the log keep only what changed. You always give and get the whole.

```ts
const scans = diffRecords(log, Scan);
const v = Array.from({ length: 1000 }, (_, i) => i);
await scans.add({ entity: 'roof', stamp: 1, body: { name: 'roof', v } });
await scans.replace({ entity: 'roof', stamp: 2, body: { name: 'roof', v: v.with(500, -1) } });
(await scans.latest('roof')).value?.body.v[500]; // => -1
(await scans.history('roof')).value.map((r) => r.body.v[500]); // => [500, -1]
```

It pays for records of some kilobytes of which a part changes. Small ones are written whole by themselves. Erasing an old version leaves the later ones readable.

## Try it

Which archetype fits "the highest bid, and who made it"?

<details><summary>Answer</summary>

`ranked`. The greatest number alone would lose the name, and `ranked` keeps the whole body of the highest `rank`.

```ts
const Bid = kind('bid@1', {
  body: z.object({ rank: z.int(), by: z.string() }),
  archetype: 'ranked',
  samples: [{ rank: 1, by: 'ana' }, {}],
});
const auction = await PenLog.open({
  engine: memoryEngine(),
  vault: memoryVault(),
  signer: signerOf(generateSigningKey()),
  door: () => null,
  ...kindsOf([Bid]),
});
const bids = records(auction, Bid);
await bids.addAll([
  { entity: 'lamp', body: { rank: 300, by: 'ana' } },
  { entity: 'lamp', body: { rank: 450, by: 'bina' } },
  { entity: 'lamp', body: { rank: 400, by: 'ana' } },
]);
(await bids.value('lamp')).value; // => { rank: 450, by: 'bina' }
```

</details>

Next: [Before you ship](07-before-you-ship.md)
