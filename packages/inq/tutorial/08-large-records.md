# 8. Large records

A new version of a large record mostly repeats the old one. Where a kind allows it, InQ keeps only what changed, and you go on giving and getting whole bodies.

```ts
import { generateSigningKey } from '@cosys/crypto';
import {
  diffRecords,
  InQ,
  kind,
  kindsOf,
  memoryEngine,
  memoryVault,
  signerOf,
  withDiffs,
} from '@cosys/inq';
import { z } from 'zod';

const Map = withDiffs(
  kind('map@1', {
    body: z.object({ name: z.string(), height: z.array(z.number()) }),
    samples: [{ name: 'hill', height: [1, 2] }, {}],
  }),
);
const db = await InQ.open({
  engine: memoryEngine(),
  vault: memoryVault(),
  signer: signerOf(generateSigningKey()),
  door: () => null,
  ...kindsOf([Map]),
});
const maps = diffRecords(db, Map); // in place of `records`

const before = Array.from({ length: 1000 }, (_, i) => i);
const first = await maps.add({
  entity: 'hill',
  stamp: 1,
  body: { name: 'hill', height: before },
});
await maps.replace({
  entity: 'hill',
  stamp: 2,
  body: { name: 'hill', height: before.map((x, i) => (i === 500 ? -1 : x)) },
});
(await maps.latest('hill')).value?.body.height[500]; // => -1
(await maps.history('hill')).value.map((r) => r.body.height[500]); // => [500, -1]
```

- It pays for texts and lists of some kilobytes of which a part changes. A small record, and one of which most changed, is written whole by itself.
- All other readers get every version whole: `containing`, series, vectors, `Sql` and tables.
- A kind that is in use and now takes diffs is another kind. Begin `map@2`.
- `records` refuses such a kind. `diffRecords` has `add`, `replace`, `latest`, `history` and `frames`.

## Versions as tensors

`frames` gives every version of a list of numbers in two arrays. `pool` has each part of 64 numbers once, and `index` says which part stands where in each version:

```ts
import { changedLeaves, frame, stacked } from '@cosys/inq';

const { value: frames } = await maps.frames('hill', 'height');
frame(frames, 0)[500]; // => 500
frame(frames, 1)[500]; // => -1
stacked(frames).shape; // => [2, 1000]
changedLeaves(frames, 0, 1); // => [7]
```

In a tensor library a version is the gather `pool.reshape(-1, leaf)[index.reshape(versions, -1)[v]]`, cut to `length`. `changedLeaves` looks only at the index, so two versions are compared without
reading a number.

## Forgetting a version

A later version can still be read when an earlier one is forgotten. InQ first writes what the next one read as:

```ts
const { kept } = await db.redact([first], { stamp: 3 });
kept.length; // => 1
(await maps.latest('hill')).value?.body.height[500]; // => -1
(await maps.history('hill')).value.length; // => 1
```

If you hand over keys yourself, hand over those of the records in `kept` too. A version whose base has not come yet is named in `without` beside the answer.

## Diffs by themselves

`diffOf` and `withDiff` work on any two JSON values, for a preview of what an edit would change:

```ts
import { diffOf, isDiff, withDiff } from '@cosys/inq';

const text = 'InQ keeps what was written. '.repeat(20);
const change = diffOf({ text, n: 1 }, { text: `${text}And more.`, n: 1 });
isDiff(change); // => true
withDiff({ text, n: 1 }, change); // => { text: `${text}And more.`, n: 1 }
diffOf({ n: 1 }, { n: 2 }); // => null
```

It is `null` when the diff would take as much room as the whole.
