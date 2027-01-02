# Values that merge, versions, and large records that change a little

Devices write apart, so more than one record about a thing can be right. Say on the kind how they come together. The examples are one program.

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

const Offer = kind('offer@1', {
  body: z.object({ rupees: z.int(), sold: z.boolean(), seen: z.array(z.string()) }),
  archetype: product({ rupees: 'least', sold: 'any', seen: 'algebraic' }),
  samples: [{ rupees: 500, sold: false, seen: [] }, {}],
});
const Shop = kind('shop@1', {
  body: z.object({ city: z.string() }),
  archetype: versioned('categorical'),
  samples: [{ city: 'Patan' }, {}],
});
const Scan = withDiffs(
  kind('scan@1', {
    body: z.object({ v: z.array(z.number()) }),
    archetype: versioned('categorical'),
    samples: [{ v: [1, 2] }, {}],
  }),
);
const log = await PenLog.open({
  engine: memoryEngine(),
  vault: memoryVault(),
  signer: signerOf(generateSigningKey()),
  door: () => null,
  ...kindsOf([Offer, Shop, Scan]),
});
```

## One value from all the records of a thing

```ts
const offers = records(log, Offer);
await offers.add({ entity: 'lamp', stamp: 1, body: { rupees: 900, sold: false, seen: ['ana'] } });
await offers.add({ entity: 'lamp', stamp: 2, body: { rupees: 850, sold: true, seen: ['bina'] } });
await offers.value('lamp');
// => { standing: 'as-held', value: { rupees: 850, sold: true, seen: ['ana', 'bina'] } }
await offers.replace({ entity: 'lamp', body: { rupees: 1, sold: false, seen: [] } }); // throws PenError
```

| `archetype`                | The value                                                       | Use it for                            |
| -------------------------- | --------------------------------------------------------------- | ------------------------------------- |
| `monoidal`                 | the sum                                                         | counts, where each event is one record |
| `algebraic`                | the greatest number, the union of lists                         | tags, high-water marks                |
| `least`                    | the least                                                       | lowest offers, earliest dates         |
| `any`, `every`             | true once one says so, or while all do                          | sold, agreed                          |
| `ranked`                   | the whole body with the highest `rank`                          | the best bid and who made it          |
| `numerical`, `categorical` | all of them, in order                                           | measurements, statements              |
| `ephemeral`                | the last one                                                    | who is typing                         |
| `product({ .. })`          | each part by its own, and it names every field of the body      | most real kinds                       |
| `versioned(..)`            | the latest version, others written apart in `others`            | whatever is corrected                 |

- A sum counts every record, so a retry that makes a second record counts twice. A union never shrinks.
- The value is worked out on each device and never sent. Never save it as a record.
- A SQL table with `merged` holds it for every entity.

## Corrections

```ts
const shops = records(log, Shop);
await shops.add({ entity: 'shop:1', stamp: 1, body: { city: 'Patan' } });
await shops.replace({ entity: 'shop:1', stamp: 5, body: { city: 'Thimi' } });
(await shops.latest('shop:1')).value?.body.city; // => 'Thimi'
(await shops.latest('shop:1', { asOf: 3 })).value?.body.city; // => 'Patan'
(await shops.history('shop:1')).value.length; // => 2
```

- When two people replaced the same version apart, `latest` shows one of them, the same on every device, and the rest in `others`. Show that there are others. The next `replace` settles it.
- `{ asOf: stamp }` is what was in force then by all that is held now. `{ at: point }` is what this device knew at a point of its own log.
- `latestSince(point)` gives the things that may have changed since, to bring a saved list up after a start.
- `replace` rubs nothing out. To erase, redact every version that holds the content.

## Large records that change a little

`withDiffs` on the kind lets the log keep only what changed, and `diffRecords` takes the place of `records`. You give and get whole bodies.

```ts
const scans = diffRecords(log, Scan);
const v = Array.from({ length: 1000 }, (_, i) => i);
const first = await scans.add({ entity: 'roof', stamp: 1, body: { v } });
await scans.replace({ entity: 'roof', stamp: 2, body: { v: v.with(500, -1) } });
await log.redact([first], { stamp: 3 });
(await scans.latest('roof')).value?.body.v[500]; // => -1
```

- It pays from some kilobytes, when part of a body changes. Small bodies are written whole by themselves.
- Versions after a redacted one stay readable. `kept` of `redact` and `move` names records that hold what the next version read as. If you hand over keys yourself, hand over theirs too.
- `scans.frames(entity, path)` gives every version of a list of numbers as tensors, for `frame` and `stacked`.
- A kind in use that now takes diffs is another kind: begin `scan@2`. Update every device to 1.4.0 first.

## Change what a kind holds

- Never change what `reading@1` accepts: begin `reading@2`, and read both. Hold the kinds to a saved `describedKinds` with `changedKinds` in a test.
- A field that the schema does not know is refused, and so is a concept the app does not know. That record waits for a version of the app that does.

More: [merge](https://github.com/cosys-work/cosys/blob/main/packages/penlog/README.md#merge-the-records-of-one-thing), [versions that hold only what changed](https://github.com/cosys-work/cosys/blob/main/packages/penlog/README.md#versions-that-hold-only-what-changed), [kinds](https://github.com/cosys-work/cosys/blob/main/packages/penlog/README.md#say-what-a-record-holds).
