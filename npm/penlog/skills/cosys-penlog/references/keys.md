# Keys: who may write, devices, theft, backup and erasure

Everything here is for a sealed log: one opened with a `vault`, or by `openFolder`. An author is an Ed25519 public key in hex. Each record
has a key of its own in the vault, and its author owns that key until it is moved.

| To do                                   | Call                                                                         |
| --------------------------------------- | ---------------------------------------------------------------------------- |
| erase a record                          | `log.redact(ids, { stamp })`                                                 |
| give a record to somebody else          | `log.move(ids, { stamp, to })`, then `handover`, and `handed` once they have it |
| let somebody read                       | `log.keys(ids)`, sent in secret, and their `log.accept(keys)`                |
| let people join and leave               | `Groups`, `changeOf`, `inEpoch`                                              |
| keep one person's devices level         | `log.sync(new Mailbox(keeper, { secret, members }), reached)`                |
| report a stolen key                     | `log.signedBy(key)`, `reportOf`, `StolenKeys`                                |
| back up, and restore                    | `log.backUp(backup, Date.now())`, `log.restore(backup)`                      |
| say what became of a request to erase   | `receiptOf`                                                                  |
| agree on which records count            | `Seals`, `sealOf`, `stampOf`                                                 |

## Set up devices that can be shut out

A group is begun by a recovery key that is on no device. Each device has a key of its own. The examples are one program.

```ts
import { generateSigningKey } from '@cosys/crypto';
import {
  Backup,
  changeOf,
  devicesOf,
  ErasureReceipt,
  Groups,
  inEpoch,
  kind,
  kindsOf,
  Mailbox,
  MEMBERSHIP,
  memoryEngine,
  memoryKeeper,
  memoryVault,
  PenLog,
  receiptOf,
  records,
  reportOf,
  signerOf,
  STOLEN_KEY,
  StolenKeys,
} from '@cosys/penlog';
import { z } from 'zod';

const Note = kind('note@1', { body: z.object({ text: z.string() }), samples: [{ text: 'a' }, {}] });
const paper = generateSigningKey(); // printed, and kept on no device

async function open(secret: Uint8Array) {
  const groups = new Groups((_, by) => by === signerOf(paper).author); // which groups to believe
  const stolen = new StolenKeys((report) => groups.mayManage(report));
  const log = await PenLog.open({
    engine: memoryEngine(), // and sqlVault in a file of its own, or openFolder for both
    vault: memoryVault(),
    signer: signerOf(secret),
    door: (r) => groups.mayWrite(r),
    stolen,
    ...kindsOf([Note, ErasureReceipt]),
  });
  groups.learn(await log.scan({ concepts: [MEMBERSHIP] })); // what was held before this start
  return { log, groups, stolen, secret, key: signerOf(secret).author };
}
const [recovery, phone, laptop] = [
  await open(paper),
  await open(generateSigningKey()),
  await open(generateSigningKey()),
];
const change = { concept: MEMBERSHIP, entity: 'family', body: {} };
const [family = ''] = await recovery.log.append([
  { ...change, stamp: 1, refs: changeOf(null, { adds: [phone.key, laptop.key] }) },
]);
await phone.log.pull(recovery.log.served());
await laptop.log.pull(recovery.log.served());

const epoch = (d: typeof phone) => {
  const now = d.groups.now(family);
  return now ? inEpoch(now) : []; // on every record that a member writes
};
const write = (d: typeof phone, text: string, stamp: number) =>
  d.log.append([Note.draft({ entity: 'list', stamp, body: { text }, refs: epoch(d) })]);

const keeper = memoryKeeper(); // couchKeeper or s3Keeper in a real program
const sync = (d: typeof phone) =>
  d.log.sync(new Mailbox(keeper, { secret: d.secret, members: devicesOf(d.groups, family, d.stolen) }));
const [milk = ''] = await write(phone, 'milk', 2);
(await sync(phone)).standing; // => 'in'
(await sync(laptop)).standing; // => 'in'
(await records(laptop.log, Note).latest('list')).value?.body.text; // => 'milk'
```

- Keep `reached` from each `sync` and pass it as the second argument next time.
- `standing` is `waits` until another device has handed this one the key, and `out` when it does not belong.
- To shut out a lost device, append `changeOf(groups.now(family), { removes: [key] })` with the recovery key, and let another device sync. It reads nothing newer, and still opens what it had.
- `Groups` says that an author belonged as of the epoch named, and not that they still do. Compare with `groups.now(id)`, and show it.
- `new Mailbox(keeper, key)` with one shared 32-byte key is enough when no device ever has to be shut out.

## Report a stolen key

```ts
const { counts } = await recovery.log.signedBy(phone.key); // what is held by now, and stays
await recovery.log.append(
  reportOf(phone.key, { counts }).map((refs) => ({
    ...{ concept: STOLEN_KEY, entity: 'family', stamp: 3, body: {} },
    refs: [...refs, ...epoch(recovery)],
  })),
);
await laptop.log.pull(recovery.log.served());
const unsettled = (await laptop.log.signedBy(phone.key)).unsettled;
unsettled.length; // => 1
```

The recovery key had not pulled `milk`, so the report does not name it, and the laptop says so in `unsettled`. Show such records to
whoever manages the group. They report again, with `counts` or with `refuses`. Never let an app decide this by itself.

- What the key signs later is in `waiting` of a `pull`, and is not shown.
- A record it erased before the report comes back in two steps: refuse the move, and `accept` the record's key from a backup.
- A report is never taken back, and nobody can report with the stolen key itself.

## Erase, and answer for it

```ts
const draft = (text: string, stamp: number) => Note.draft({ entity: 'mine', stamp, body: { text } });
const own = await PenLog.open({
  engine: memoryEngine(),
  vault: memoryVault(),
  signer: signerOf(laptop.secret),
  door: () => null,
  ...kindsOf([Note, ErasureReceipt]),
});
const [about = '', asks = ''] = await own.append([draft('my address', 1), draft('erase it', 2)]);

const backup = new Backup(memoryKeeper(), new Uint8Array(32).fill(9)); // folderKeeper and a random key
const DAY = 24 * 60 * 60 * 1000;
await own.backUp(backup, DAY); // => { tiles: 1, keys: 2 }

await own.redact([about], { stamp: 3 });
(await own.explain(about)).state; // => 'redacted'
const receipt = await receiptOf(own, [about], { stamp: 4, answers: asks, backupDays: backup.days });
receipt.body; // => { outcome: 'complete', backupDays: 31 }
await own.append([receipt]);
await own.backUp(backup, 2 * DAY); // the new copy has no key for it
```

- Only the owner of a record's key may redact it. Look at `left` after a `move` or a `redact`: records made from it that belong to others.
- Give what is made from a record, such as a transcript or an embedding, a `made-from` ref, or nobody will know to erase it.
- To take away content for good, redact every version that holds it.
- The concept, author, stamp and refs stay. Never put a name in a concept or a ref's target.
- A kind marked `plain` can never be redacted.
- Show `redacted` and `moved` with an answer that has them: those records exist, and it went without them.
- Call a receipt a receipt, never a proof. Nobody can show that no copy was kept.

## Back up

- Call `backUp` each day. Only what is new is written. An erased record stays in older copies for 31 days after the next backup, or `days` of your own.
- Keep the backup's key and the recovery key on paper, away from the devices. The signing key and [files](https://github.com/cosys-work/cosys/blob/main/packages/penlog/README.md#files) are in no backup.
- **Never copy the vault's file.** An old copy brings back what was erased.
- `restore` into an empty log on a new device. It brings back nothing that this log knows to be erased. `check` reads a whole copy.

## Which records count

When it matters which records count, such as votes or those of somebody who was removed, seal them. `sealOf` lists them, the signers agree
with `stampOf`, and `Seals` answers `counts`, `refused` or `null`. `null` means not settled yet, and never show it as refused. Ask `mayAgree` before agreeing.
The rules are provisional. To add one, pass `[{ name, judge }]` to `Seals` second: it can only refuse, and answers from the seal alone.

## Where keys live

- The folder's key and the signing key belong in the system's keystore, and in no log file.
- On a server or on RocksDB, wrap the engine in `encryptedEngine({ under, key })`.
- Give a sealed log a second store as `copies`, so that a start does not open every record again. Never give it the log's own, and give programs that share a log the same one.

More: [redact](https://github.com/cosys-work/cosys/blob/main/packages/penlog/README.md#redact), [who may write](https://github.com/cosys-work/cosys/blob/main/packages/penlog/README.md#who-may-write), [when a key is stolen](https://github.com/cosys-work/cosys/blob/main/packages/penlog/README.md#when-a-key-is-stolen), [back up](https://github.com/cosys-work/cosys/blob/main/packages/penlog/README.md#back-up).
