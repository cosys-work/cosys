# 7. Forgetting and backing up

Each record is encrypted under a key of its own. To forget a record is to destroy its key. The record stays, and nobody can read it again, on this device and on each
that hears of it.

```ts
import { generateSigningKey, randomBytes } from '@cosys/crypto';
import {
  Backup,
  containing,
  ErasureReceipt,
  InQ,
  kind,
  kindsOf,
  memoryEngine,
  memoryKeeper,
  memoryVault,
  receiptOf,
  records,
  signerOf,
} from '@cosys/inq';
import { z } from 'zod';

const Letter = kind('letter@1', {
  body: z.object({ text: z.string().min(1) }),
  samples: [{ text: 'a' }, { text: '' }],
});
const signer = signerOf(generateSigningKey());
const open = () =>
  InQ.open({
    engine: memoryEngine(),
    vault: memoryVault(),
    signer,
    door: () => null,
    ...kindsOf([Letter, ErasureReceipt]),
  });
const db = await open();
const letters = records(db, Letter);
const first = await letters.add({ entity: 'l:1', stamp: 1, body: { text: 'Dear Ana' } });
const summary = await letters.add({
  entity: 'l:1-short',
  stamp: 2,
  body: { text: 'A greeting' },
  refs: [{ role: 'made-from', target: first }],
});
const other = await letters.add({ entity: 'l:2', stamp: 3, body: { text: 'Dear Bina' } });
```

## Back up

Back up before you need it:

```ts
const DAY = 24 * 60 * 60 * 1000;
// folderKeeper('/media/disk/letters') of '@cosys/inq/node', or couchKeeper or s3Keeper, in a real program.
const store = memoryKeeper();
const paper = randomBytes(32); // kept away from the devices, such as on paper
const backup = new Backup(store, paper);
(await db.backUp(backup, 1 * DAY)).keys; // => 3
(await backup.check()).keys; // => 3
```

- Call `backUp` each day with `Date.now()`. Only what is new is written.
- `check` reads a whole backup and throws when something is missing or damaged. Call it now and then.
- A backup holds the records and their keys. The signing key is not in it, so keep that apart or give the person a new one.
- One program at a time backs up to a store.

On a new device, open an empty database and restore:

```ts
const replaced = await open();
(await replaced.restore(new Backup(store, paper))).keys; // => 3
(await records(replaced, Letter).latest('l:2')).value?.body.text; // => 'Dear Bina'
```

`backup.list()` gives when each copy was made, and `restore(backup, at)` takes an older one.

## Forget

```ts
const { moved, left } = await db.redact([first], { stamp: 4 });
moved.length; // => 2
left; // => []
(await db.explain(first)).state; // => 'redacted'
(await db.explain(summary)).state; // => 'redacted'

(await letters.all()).value.map((r) => r.id); // => [other]
const found = await containing(db, 'letter@1', { text: 'Dear Ana' });
[found.value.length, found.redacted.length]; // => [0, 2]
```

- What says it was `made-from` a record is forgotten with it. Write that ref on every summary, translation, thumbnail and embedding.
- `left` names what was made from it and belongs to somebody else. It can still be read, so tell the person.
- To forget everything about somebody, redact the ids of `history(entity)` for each of your kinds.
- Only the owner of a record may forget it, which is its author unless the key was moved.
- The concept, author, stamp and refs stay. Never put a name or anything private in them.
- It cannot be undone, except from a backup.

Devices that share hear of it at the next `sync` or `pull`, and destroy their keys. A copy that somebody made outside InQ is out of reach, such as a screenshot or an export.

## Answer a request to erase

When a person asks for it, keep the request as a record, forget, and sign what became of it:

```ts
const asks = await letters.add({ entity: 'l:2', stamp: 5, body: { text: 'Please erase it' } });
await db.redact([other], { stamp: 6 });
const receipt = await receiptOf(db, [other], {
  stamp: 7,
  answers: asks,
  backupDays: backup.days,
});
receipt.body; // => { outcome: 'complete', backupDays: 31 }
await db.append([receipt]);
```

`outcome` is `partial` when something remains, and the receipt then names it. It is what the holder signs. **It proves nothing**, since nobody can show that no copy was kept, so do not
call it proof.

## Forgotten, and still in a backup

What is forgotten is not in the next backup. Older copies still have it, and are taken away after 31 days:

```ts
const next = await db.backUp(backup, 2 * DAY);
next.dropped; // => 3
await db.backUp(backup, 40 * DAY);
(await backup.list()).length; // => 1
```

So something that was forgotten can be got back for 31 days after the next backup. `new Backup(store, key, { days: 7 })` makes that a week. Say the number where you promise somebody
that their data is gone.

## Give a record to somebody else

`move` gives the key of a record to another owner, who alone may then read it and forget it:

```ts
const bina = signerOf(generateSigningKey());
const gift = await letters.add({ entity: 'l:3', stamp: 8, body: { text: 'For you' } });
await db.move([gift], { stamp: 9, to: bina.author });
(await db.handover([gift])).size; // => 1
await db.handed([gift]); // once Bina says that the key came
(await db.explain(gift)).state; // => 'moved'
```

Send Bina the keys of `handover` over a channel that keeps them secret, and they take them with `accept`. Until `handed` the key is still on this device.
