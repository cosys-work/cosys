# 10. Going live

## Keys

| Key                                                                  | What it opens                          | Where it belongs                             | If it is lost                                        |
| -------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------- | ---------------------------------------------------- |
| the folder's key, or those of `encryptedEngine` and `encryptedVault` | everything on this device              | the system's keystore                        | restore a backup                                     |
| the signing key                                                      | writing as this device                 | the system's keystore, never on two devices  | give the device a new one, and remove the old        |
| the mailbox's key                                                    | what passes between a person's devices | the keystores of those devices               | make a new mailbox                                   |
| the backup's key                                                     | the whole backup                       | on paper, or with somebody the person trusts | begin a new backup                                   |
| the recovery key                                                     | who belongs to the group of devices    | on paper                                     | without another manager, nobody can change the group |

A `Signer` is an `author` and a `sign`, so the secret can stay inside a phone's keystore: `{ author: publicKeyInHex, sign: (message) => keystore.sign(message) }`, with Ed25519.

## Hold your kinds to what they were

Records are never rewritten, so what `task@1` takes must stay as it is. Save what your kinds say of themselves, and let a test hold them to it:

```ts
import { changedKinds, describedKinds, kind } from '@cosys/inq';
import { z } from 'zod';

const Task = kind('task@1', {
  body: z.object({ title: z.string() }),
  samples: [{ title: 'Dig' }, { title: 1 }],
});
const saved = describedKinds([Task]); // write this to a file once, and commit it

changedKinds([Task], saved); // => []

const Changed = kind('task@1', {
  body: z.object({ title: z.string(), due: z.string() }),
  samples: [{ title: 'Dig', due: 'May' }, { title: 1 }],
});
changedKinds([Changed], saved).length > 0; // => true
```

Zod and ArkType describe themselves. For Valibot use `toStandardJsonSchema` of `@valibot/to-json-schema`, for Effect `Schema.toStandardJSONSchemaV1`, and for anything else give the
kind a JSON Schema as `describes`. A rule of your own, such as Zod's `refine`, shows in the samples alone, so give one that it refuses.

## Tests to have

- The kinds against what was saved of them, as above.
- The door: a record by a stranger is refused.
- Two databases that write apart and then `sync` show the same, also in `others`.
- What was redacted is gone from every screen, table and export.
- A backup can be restored into an empty database with only the key on paper.

`memoryEngine`, `memoryVault`, `memoryKeeper` and `memoryRemote` make all of these quick.

## What things cost

These were measured on ordinary computers, and a phone is slower:

- Saving one record takes about 2 ms, most of it for signatures. Records given together to `addAll` share a write and a tile.
- Checking a signature takes about 1 ms, so a first pull of 10,000 records takes about 11 seconds. With `nativeCheck` it takes under two.
- The first read after a start opens records again. With `copies` and `warm`, the first read of one entity among 24,576 records took 9 ms and not 1.7 s.

`nativeCheck` is the platform's own check of a signature. In Node:

```ts
import { createPublicKey, verify } from 'node:crypto';

import { generateSigningKey } from '@cosys/crypto';
import { InQ, kindsOf, memoryEngine, memoryVault, records, signerOf } from '@cosys/inq';

const der = Buffer.from('302a300506032b6570032100', 'hex');
const nativeCheck = (signature: Uint8Array, message: Uint8Array, key: Uint8Array) =>
  verify(
    null,
    message,
    createPublicKey({ key: Buffer.concat([der, key]), format: 'der', type: 'spki' }),
    signature,
  );
const db = await InQ.open({
  engine: memoryEngine(),
  vault: memoryVault(),
  signer: signerOf(generateSigningKey()),
  door: () => null,
  nativeCheck,
  ...kindsOf([Task]),
});
await records(db, Task).add({ entity: 't:1', body: { title: 'Dig' } });
(await db.verify()).refused; // => []
```

Only its yes is used, so it cannot make two devices disagree.

## When something is wrong

| What you see                                         | What to do                                                                                                         |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| an `InQError` on `add` that names a field            | The body is not what the kind takes. Nothing was written.                                                          |
| "this engine holds a sealed log"                     | It was opened without its `vault`. Give it.                                                                        |
| a wrong key for a folder or an engine                | It is refused before anything is read. Look for the right key, or restore a backup.                                |
| a record is not there                                | `db.explain(id)` says why, in `state` and in words.                                                                |
| another device does not get something                | Look at `refused` and `waiting` of its `pull`, or `pulled` of its `sync`. Most often its door or its kinds differ. |
| `standing` of a `sync` is `'waits'`                  | No other device has synced since this one was added. Sync one.                                                     |
| records in `waiting` of a concept that you know      | The device runs an older version of the app that does not. Update it, and pull again.                              |
| doubt whether somebody changed the store             | `db.verify()` checks every record held, and names those that are not what their author signed.                     |
| `instanceof InQError` is false, or a log opens oddly | There may be two copies of PenLog. Run `npm ls @cosys/penlog`.                                                     |

An `InQError` is the class `PenError` of PenLog, so that is the `name` it shows. Any other error comes from your driver, your `fetch` or your own callbacks.

## Before the first person uses it

- The keys are in the keystore, and not in a file or a log.
- There is a backup, and it was restored once.
- Ids are used as entities, as targets of refs and in concept names, and no names of people.
- The privacy text says how many days a backup keeps what was erased.
- Screens say "so far" where `standing` is `as-held`, and show `others` where there are any.

## What InQ does not do

- It does not decide who may read what within one database. Keep one for each group of readers.
- It cannot reach a copy that somebody made outside it.
- It has no server of its own. CouchDB, S3 or your own program carries the records.
- It has no store for files. Keep a large file elsewhere, and its address in a record.

## Versions

From 1.0.0 a name that InQ has is not removed or given another meaning before 2.0.0. InQ depends on one exact version of PenLog, and
what was written with an older InQ opens in a newer one.
