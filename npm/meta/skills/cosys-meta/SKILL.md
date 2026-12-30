---
name: cosys-meta
description: Work with pen-only logs, merges, seals, grants and law tests using @cosys/meta. Use when several devices write the same records without a server, when asking whether a value needs coordination, when checking who may see something, or when testing a merge.
---

# @cosys/meta

Records are written in pen: a log only grows, and two logs join by set union. What a program
computes from a log decides whether its parties must coordinate.

## A log on two devices

```ts
import { PenLog, type Rec } from '@cosys/meta';

const steps = (id: string, stamp: number, body: number): Rec<number> => ({
  id,
  concept: 'steps@1',
  author: 'asha',
  stamp,
  entity: 'asha',
  refs: [],
  body,
});

const phone = PenLog.of([steps('a', 1, 4000), steps('b', 2, 2500)]);
const watch = PenLog.of([steps('b', 2, 2500), steps('c', 3, 1000)]);
const both = phone.merge(watch);

both.size; // => 3
both.asOf(2).size; // => 2
both.append(steps('a', 1, 9999)); // throws PenError
```

## Declare what a record is

```ts
import {
  categorical,
  concept,
  has,
  hasVersions,
  metatype,
  one,
  text,
  versioned,
} from '@cosys/meta';

const authored = metatype({ name: 'authored', version: 1, rules: [has('title')] });
const page = concept({
  name: 'page',
  version: 1,
  metatype: 'organisational',
  archetype: versioned(categorical),
  kinds: [authored],
  fields: { title: text() },
  relations: { book: one('book', 'book') },
});

hasVersions(page.concept.archetype); // => true
```

The library's metatypes and archetypes are sealed: branch on them with `match`. Your own go in `kinds` and
never change a merge. The [README](../../README.md#declare-a-concept) has the composers.

## A log that is kept

`PenLog.of` holds records in memory, and each write gives a new log. `PenLog.open` gives one log that is written to:

```ts
import { read, type View } from '@cosys/meta';

const kept = await PenLog.open({
  door: (r) => (r.author === 'mallory' ? 'not on the roll' : null),
});
await kept.append(both.records());
await kept.append([{ ...steps('d', 4, 1), author: 'mallory' }]); // throws PenError

const sum: View<number, number> = {
  name: 'total',
  of: (records) => records.reduce((n, r) => n + r.body, 0),
};
read(sum, both); // => 7500
await read(sum, kept); // => 7500
(await PenLog.held(kept, { ids: ['a'] })).size; // => 1
```

`read`, `readAsOf` and `run` take either log, and give a promise for an open one. For any other function here, pass
`await PenLog.held(kept)`. It leaves out sealed records whose key is not on this device.

This log is in memory too. To keep it on disk, import `@cosys/penlog` and give `open` an `engine`, and a `vault` to have it encrypted
and signed. Without that import an engine or a vault is refused.

## Ask whether an answer needs coordination

```ts
import { cond, coordination, maxMerge, sumMerge } from '@cosys/meta';

const best = cond<number, number>('best', maxMerge, (r) => r.body);
const total = cond<number, number>('total', sumMerge, (r) => r.body);

best.of(both.records()); // => 4000
total.of(both.records()); // => 7500

coordination(best); // => 'free'
coordination(total); // => 'once'
```

`free` means any order and any repeats give the same answer. `once` means each record must count one
time, which a log already ensures. `sealed` means the answer waits for a seal.

## Close something with a seal

```ts
import { sealCounts } from '@cosys/meta';

const rule = { kind: 'quorum', parties: ['asha', 'bina', 'chandra'], need: 2 } as const;
sealCounts(rule, [{ by: 'asha' }]); // => { counts: false, reason: 'quorum: 1 of 2' }
sealCounts(rule, [{ by: 'asha' }, { by: 'bina' }]); // => { counts: true }
```

## Check who may do what

```ts
import { check, grantRecord, type Namespace } from '@cosys/meta';

const rules: Namespace = {
  doc: { viewer: { union: [{ this: true }, { computed: 'editor' }] } },
};
const grants = PenLog.of([
  grantRecord(
    { object: 'doc:1', relation: 'editor', subject: { key: 'bina' } },
    'asha',
    5,
    (r) => `grant-${r.stamp}`,
  ),
]);

check(grants, rules, 'bina', 'viewer', 'doc:1'); // => true
check(grants, rules, 'bina', 'viewer', 'doc:1', { asOf: 4 }); // => false
check(grants, rules, 'chandra', 'viewer', 'doc:1'); // => false
```

A grant is taken back by a new record of concept `GRANT` whose `retracts` ref names it.

## Test a merge

```ts
import { gen, mergeLaws } from '@cosys/meta';

mergeLaws('best', maxMerge, gen.int(0, 9)); // a law that fails is reported with a small counterexample
```

## Keep SQL in pen

```ts
import { penGuard } from '@cosys/meta';

penGuard('INSERT INTO notes VALUES (1)'); // => null
penGuard('DELETE FROM notes WHERE id = 1') === null; // => false
```

## Rules

- A record's id must come from its content, so one id never names two records.
- Correct a record with a new one that names it in `refs` (`supersedes` or `retracts`).
- Never read a clock inside a merge or a view. Pass the time in, or use `asOf`.
- A bound that must hold (stock at zero or above) needs a seal. A growing set or a maximum does not.
- Run `mergeLaws` on every new merge.
- Pass an open log to what needs it, as an argument. Do not keep one in a global.

More: [README](../../README.md).
