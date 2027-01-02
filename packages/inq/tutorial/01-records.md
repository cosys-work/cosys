# 1. Records

A database of InQ holds records. A record is added and never changed. To change something you add a record that takes the place of an earlier
one, so what was known before stays known.

## Say what a record holds

A kind has a name with a version, a schema for the body, and samples of what it takes and refuses:

```ts
import { kind } from '@cosys/inq';
import { z } from 'zod';

const Task = kind('task@1', {
  body: z.object({
    title: z.string().min(1),
    done: z.boolean().default(false),
  }),
  samples: [{ title: 'Water the plants' }, { title: '' }], // one it takes, one it refuses
});
```

The samples hold you to your own definition later, in [a test](10-going-live.md#hold-your-kinds-to-what-they-were).

## Open a folder

In Node, `openFolder` makes the folder when it is not there, and opens it when it is:

```ts
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { generateSigningKey, randomBytes } from '@cosys/crypto';
import { records, signerOf } from '@cosys/inq';
import { openFolder } from '@cosys/inq/node';

const folder = mkdtempSync(join(tmpdir(), 'inq-tasks-'));
const key = randomBytes(32); // opens the folder
const signer = signerOf(generateSigningKey()); // signs what this device writes

const db = await openFolder(folder, { key, kinds: [Task], signer });
const tasks = records(db, Task);
```

Make both keys once and keep them in the system's keystore. Without `key` nothing in the folder can be read again. Everything on the disk is
encrypted, and every record is signed by its author, who is named by the public half of the signing key.

On a phone, in a browser or on a server, open with [`InQ.open`](05-storage.md) and an engine of your choice.

## Write

```ts
const first = await tasks.add({ entity: 'task:1', stamp: 1, body: { title: 'Buy seeds' } });
await tasks.replace({ entity: 'task:1', stamp: 2, body: { title: 'Buy seeds', done: true } });
await tasks.addAll([
  { entity: 'task:2', stamp: 3, body: { title: 'Dig' } },
  { entity: 'task:3', stamp: 4, body: { title: 'Sow' } },
]);
```

- `entity` is what the record is about: an id of yours, such as a ULID.
- `stamp` is the time in milliseconds. Leave it out for now. The examples here use small numbers so that they are easy to read.
- `add` gives the record's id.
- `addAll` saves them together or not at all, and is much quicker than one call for each.
- Two records that you `add` to one entity stand beside each other, as two readings of a sensor do. `latest` gives the last of them, and the rest in `others`.
- `replace` takes the place of the latest record of the entity. It writes the whole body and not only the fields that changed.

A body that the schema refuses is not written, and neither is one with a field that the schema does not know:

```ts
await tasks.add({ entity: 'task:4', body: { title: '' } }); // throws PenError
await tasks.add({ entity: 'task:4', body: { title: 'Rest', colour: 'green' } as never }); // throws PenError
```

The error is an `InQError`, and its message names the field.

## Read

```ts
const latest = await tasks.latest('task:1');
latest.value?.body; // => { title: 'Buy seeds', done: true }

(await tasks.history('task:1')).value.map((r) => r.body.done); // => [false, true]
(await tasks.all()).value.length; // => 4
```

`all` gives every record, old versions too. For a list of the latest of each, ask `latestSince(null)`, and later ask again with the point it gave:

```ts
const list = await tasks.latestSince(null);
[...list.entities].map(([entity, l]) => [entity, l.value?.body.title]);
// => [['task:1', 'Buy seeds'], ['task:2', 'Dig'], ['task:3', 'Sow']]

await tasks.replace({ entity: 'task:2', stamp: 5, body: { title: 'Dig', done: true } });
const news = await tasks.latestSince(list.point);
[...news.entities.keys()]; // => ['task:2']
```

The point is a text. Keep it beside the list, and after a restart only what was written since has to be read.

## Read the past

```ts
(await tasks.latest('task:1', { asOf: 1 })).value?.body.done; // => false

const before = await db.snapshot('before the cleanup');
await tasks.replace({ entity: 'task:3', stamp: 6, body: { title: 'Sow in rows' } });
(await tasks.latest('task:3', { at: before })).value?.body.title; // => 'Sow'
(await tasks.latest('task:3')).value?.body.title; // => 'Sow in rows'
```

- `asOf` goes by the stamps. It gives what was in force at a time by all that is known today, also by what arrived late.
- `at` goes by what this device had. It gives what somebody who looked then would have seen here.

## Keep a screen up to date

`watch` tells what to show now, and after each change what to add and what to take away:

```ts
const shown = new Map<string, string>();
const stop = await new Promise<() => void>((ready) => {
  const end = tasks.watch(({ shown: came, hidden }) => {
    for (const r of came) shown.set(r.id, r.body.title);
    for (const id of hidden) shown.delete(id);
    ready(() => end());
  });
});
shown.size; // => 6
stop();
```

Give `{ entity }` to watch one thing, and `failed` to hear of an error.

## When a record is not there

```ts
(await db.explain(first)).state; // => 'open'
(await db.explain('f'.repeat(64))).state; // => 'unknown'
db.close();
```

| State      | What it means                                                          |
| ---------- | ---------------------------------------------------------------------- |
| `open`     | It can be read here.                                                   |
| `redacted` | It was [forgotten](07-forgetting.md). It says by whom and when.        |
| `sealed`   | It is here and its key has not come.                                   |
| `moved`    | Its key was given to someone else.                                     |
| `awaited`  | Another record points at it, and it has not come.                      |
| `waiting`  | It came, and the [door](06-sharing.md#the-door) did not let it in yet. |
| `invalid`  | It was opened, and its kind refuses what it holds.                     |
| `refused`  | It was turned away, and `why` says the reason.                         |
| `unsigned` | The signature of its author has not come.                              |
| `unknown`  | Nothing here has heard of it.                                          |

The states stay the same between versions, so an app can have words of its own for each.

## Link records

A record names others in `refs`, each with a role of your choice:

```ts
const again = await openFolder(folder, { key, kinds: [Task], signer });
const more = records(again, Task);
const plan = await more.add({ entity: 'plan:1', stamp: 7, body: { title: 'Spring' } });
await more.add({
  entity: 'task:5',
  stamp: 8,
  body: { title: 'Mulch' },
  refs: [{ role: 'part-of', target: plan }],
});
(await more.latest('task:5')).value?.refs; // => [{ role: 'part-of', target: plan }]
again.close();
```

- Concepts, authors, stamps and refs can be read by whoever holds the encrypted records, and stay when a record is forgotten. Use ids as targets, and never
  a name.
- `made-from` has a meaning of its own: a record that says it was made from another, such as a summary, is forgotten together with it.
- `supersedes` is the role that `replace` writes.

## Change what a kind holds

Records are never rewritten, so a name goes on meaning what it meant. For another shape, begin `task@2`, keep `task@1` among the kinds, and
read both. A new version may be written to an entity whose old records are `task@1`.
