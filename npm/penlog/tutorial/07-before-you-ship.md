# 7. Before you ship

Records stay for years, and so do mistakes in them. This chapter has what to set up before the first real one is written.

```ts
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { generateSigningKey, randomBytes } from '@cosys/crypto';
import { Backup, changedKinds, describedKinds, kind, records, signerOf } from '@cosys/penlog';
import { folderKeeper, openFolder } from '@cosys/penlog/node';
import { z } from 'zod';

const Reading = kind('reading@1', {
  body: z.object({ degrees: z.number(), place: z.string() }),
  samples: [{ degrees: 20.5, place: 'roof' }, { degrees: 'warm' }],
});
const ana = signerOf(generateSigningKey());
const here = () => mkdtempSync(join(tmpdir(), 'sensors-'));
const log = await openFolder(here(), { key: randomBytes(32), signer: ana, kinds: [Reading] });
const readings = records(log, Reading);
await readings.add({ entity: 'sensor:1', stamp: 1, body: { degrees: 21, place: 'roof' } });
```

## Back it up

A backup holds the log and the keys of its records, sealed under a key of its own. Keep that key away from the devices, on the paper with the recovery key for instance.

```ts
const day = 24 * 60 * 60 * 1000;
const backupKey = randomBytes(32);
const backup = new Backup(folderKeeper(here()), backupKey); // a folder on another disk
await log.backUp(backup, 1 * day); // => { tiles: 1, keys: 1 }
```

Call it each day, with `Date.now()`. Only what is new is written. On a new device, open an empty log and restore into it:

```ts
const fresh = await openFolder(here(), { key: randomBytes(32), signer: ana, kinds: [Reading] });
await fresh.restore(backup);
(await records(fresh, Reading).latest('sensor:1')).value?.body.degrees; // => 21
await backup.check(); // => { tiles: 1, keys: 1 }
```

Do not copy the vault's file in place of this. An old copy of it has the keys of whatever was erased later, and nothing ever takes them away. A `Backup` lets go of an erased record 31 days after the next backup, or after the `days` you give. Say that number in your privacy notice, and keep backing up, since the last copy stays as it is when you stop.

The signing key is in no backup, and neither are [files](../README.md#files).

## Hold your kinds still

What `reading@1` accepts today it has to accept for good, because old records are read with it. Save how your kinds describe themselves, and let a test compare.

```ts
const saved = describedKinds([Reading]); // in a file beside the kinds
changedKinds([Reading], saved); // => []

const Loosened = kind('reading@1', {
  body: z.object({ degrees: z.union([z.number(), z.string()]), place: z.string() }),
  samples: [{ degrees: 20.5, place: 'roof' }, { degrees: 'warm' }],
});
changedKinds([Loosened], saved).length > 0; // => true
```

To change the shape, leave `reading@1` and begin `reading@2`. Read both where you show them.

## Start quickly

- `openFolder` needs nothing more for a small log.
- For a large one, call `PenLog.open` yourself and give it a store for `copies`. Without it every start opens each record again. Then call `while (await log.warm());` when the app is idle.
- A window and a helper program may have the same log open. Give both the same log, vault and `copies`.

## When something is missing

Ask the log: `log.explain(id)` gives one of these, and the same word in every version.

| State      | What to do                                                                                          |
| ---------- | --------------------------------------------------------------------------------------------------- |
| `open`     | It can be read. Look at the query.                                                                  |
| `sealed`   | Its key has not come. Pass `keys(ids)` on, or sync the mailbox.                                     |
| `awaited`  | Something points at it and it has not arrived. Sync.                                                |
| `waiting`  | The door does not allow it yet: a concept of a newer app, a group not heard of, or a stolen key.    |
| `unsigned` | Its signature is on the way. Sync.                                                                  |
| `moved`    | It belongs to somebody else now.                                                                    |
| `redacted` | It was erased. Say by whom and when.                                                                |
| `invalid`  | It was opened and does not fit its kind. A kind was changed, or its author runs something else.     |
| `refused`  | The door turned it away. The reason is in the answer.                                               |
| `unknown`  | It has never been here.                                                                             |

## The list

- [ ] The key of the folder and the signing key are in the system's keystore, and in no log file.
- [ ] The `door` refuses every key that is not on the roll.
- [ ] Each device has a signing key of its own, and a [recovery key](05-a-family-of-devices.md) is on paper.
- [ ] A backup runs each day, and somebody has restored one.
- [ ] Every device runs 1.4.0 or later before you use diffs or report a stolen key. An older one cannot read or hear of them.
- [ ] No name and nothing private is in a concept, or in a ref's target. Neither is encrypted.
- [ ] Kinds that say something of a person are not `plain`.
- [ ] `pull` results are looked at, and `refused` reaches somebody.
- [ ] Screens handle `hidden`, `others` and `redacted`.
- [ ] People who may see different things have different logs. Whoever can read a log can read all of it.
- [ ] A value that changes each second is saved as one stretch of numbers a minute, since the log grows with every record.
- [ ] A test holds your kinds to their saved description.

PenLog has had no outside security review. Say so to whoever decides what goes into it.

## Try it

Erase the reading, back up once more, and see what a new device gets.

<details><summary>Answer</summary>

```ts
const [only] = (await readings.all()).value;
await log.redact([only?.id ?? ''], { stamp: 2 });
await log.backUp(backup, 2 * day);

const next = await openFolder(here(), { key: randomBytes(32), signer: ana, kinds: [Reading] });
await next.restore(backup);
(await records(next, Reading).latest('sensor:1')).value; // => null
for (const each of [log, fresh, next]) each.close();
```

`backup.list()` still names the older copy, and that one goes 31 days after it was made.

</details>

That is the whole of it. The [README](../README.md) has the other kinds of data: [files](../README.md#files), [arrays](../README.md#arrays), [links](../README.md#links), [search by meaning](../README.md#search-by-meaning) and [tools for an agent](../README.md#tools-for-an-agent).
