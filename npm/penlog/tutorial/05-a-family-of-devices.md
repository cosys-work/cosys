# 5. A family of devices

One person has a phone, a tablet and a laptop, and all of them should show the same. Then the phone is lost. This chapter sets the devices up so that a lost one can be shut out, and a stolen key can be reported.

## A group, begun by a key on paper

Each device has a signing key of its own. A group says which devices belong, and it is begun by a recovery key that is on none of them. Show it once, as words or a QR code, and have it printed.

Whoever takes a device then holds no key that manages the group. They can let nobody in, and cannot report the others.

```ts
import { generateSigningKey } from '@cosys/crypto';
import {
  changeOf,
  devicesOf,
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
  records,
  reportOf,
  signerOf,
  STOLEN_KEY,
  StolenKeys,
} from '@cosys/penlog';
import { z } from 'zod';

const Note = kind('note@1', { body: z.object({ text: z.string() }), samples: [{ text: 'a' }, {}] });
const paper = generateSigningKey(); // printed, and then forgotten by the device

async function deviceWith(secret: Uint8Array) {
  const me = signerOf(secret);
  // Anyone can begin a group, so say which ones to believe.
  const groups = new Groups((_, by) => by === signerOf(paper).author);
  const stolen = new StolenKeys((report) => groups.mayManage(report));
  const log = await PenLog.open({
    engine: memoryEngine(),
    vault: memoryVault(),
    signer: me,
    door: (r) => groups.mayWrite(r),
    stolen,
    ...kindsOf([Note]),
  });
  groups.learn(await log.scan({ concepts: [MEMBERSHIP] })); // what it held already
  return { log, groups, stolen, secret, key: me.author };
}
type Device = Awaited<ReturnType<typeof deviceWith>>;

const phone = await deviceWith(generateSigningKey());
const laptop = await deviceWith(generateSigningKey());
const recovery = await deviceWith(paper); // open only while the paper is in somebody's hand

const change = { concept: MEMBERSHIP, entity: 'family', stamp: 1, body: {} };
const [family = ''] = await recovery.log.append([
  { ...change, refs: changeOf(null, { adds: [phone.key, laptop.key] }) },
]);
for (const device of [phone, laptop]) await device.log.pull(recovery.log.served());
phone.groups.now(family)?.members.size; // => 3
```

Three, because whoever manages a group belongs to it as well. Every record by a member names the group as its author knew it, which `inEpoch` gives.

```ts
const write = ({ log, groups }: Device, text: string) => {
  const now = groups.now(family);
  if (!now) throw new Error('the group has not come yet');
  return records(log, Note).add({ entity: 'list', refs: inEpoch(now), body: { text } });
};
```

## One call to sync

The devices share a mailbox on a server that they need not trust. The mailbox's own key goes from device to device through the mailbox, sealed for each that belongs. Your app does nothing for that.

```ts
const keeper = memoryKeeper(); // couchKeeper({ fetch, url }) or s3Keeper in a real program
const sync = ({ log, groups, stolen, secret }: Device) =>
  log.sync(new Mailbox(keeper, { secret, members: devicesOf(groups, family, stolen) }));

await write(phone, 'milk');
(await sync(phone)).standing; // => 'in'
(await sync(laptop)).standing; // => 'in'
(await records(laptop.log, Note).all()).value.map((r) => r.body.text); // => ['milk']
```

The record could be read on the laptop at once, because the keys of records travel in this mailbox too. In a real program keep the `reached` that `sync` gives and pass it to the next call, which then sends and asks only for what is new.

`standing` tells the app what to show. With `waits`, no other device has handed this one the key yet, so ask the person to open one. With `out`, this device does not belong any more.

## The phone is lost

Take the paper, and remove the phone from the group.

```ts
const known = recovery.groups.now(family);
if (known)
  await recovery.log.append([
    { ...change, stamp: 2, refs: changeOf(known, { removes: [phone.key] }) },
  ]);
await laptop.log.pull(recovery.log.served());

await write(laptop, 'bread');
await sync(laptop); // makes a new key for the mailbox, which the phone is not given
await sync(phone);
(await records(phone.log, Note).all()).value.map((r) => r.body.text); // => ['milk']
```

Whoever has the phone still opens what was on it, and reads nothing newer. Change the password of the mailbox's server as well, since with it a thief can take things out.

## Its key was stolen

Removing a device does not take back what its key may still sign. If somebody else may have the key, report it. The report lists what the key had signed when you noticed, and that still counts.

```ts
await recovery.log.pull(laptop.log.served());
const { counts } = await recovery.log.signedBy(phone.key);
const now = recovery.groups.now(family);
const epoch = now ? inEpoch(now) : [];
await recovery.log.append(
  reportOf(phone.key, { counts }).map((refs) => ({
    ...{ concept: STOLEN_KEY, entity: 'family', stamp: 3, body: {} },
    refs: [...refs, ...epoch],
  })),
);
await laptop.log.pull(recovery.log.served());

await write(phone, 'send money'); // the thief, who has not heard
const pulled = await laptop.log.pull(phone.log.served());
pulled.waiting.length; // => 1
(await records(laptop.log, Note).all()).value.length; // => 2
```

What the thief writes now waits. A manager looks at it and counts it or refuses it with another report. Your app should never do that by itself.

- Two things happened before the report came: records that the thief wrote, and records that they erased. `signedBy(key).unsettled` names records that a device held and the report does not. A report with `refuses` closes them.
- To undo an erasure by the thief, refuse the move that made it, and take the record's key out of a [backup](07-before-you-ship.md). Without a backup it is gone.
- A report is never taken back. The person goes on with a new key.

## Try it

Add a tablet with the paper, and see what it can read.

<details><summary>Answer</summary>

```ts
const tablet = await deviceWith(generateSigningKey());
const current = recovery.groups.now(family);
if (current)
  await recovery.log.append([
    { ...change, stamp: 4, refs: changeOf(current, { adds: [tablet.key] }) },
  ]);
for (const device of [laptop, tablet]) await device.log.pull(recovery.log.served());
await sync(laptop); // hands the tablet the key
(await sync(tablet)).standing; // => 'in'
(await records(tablet.log, Note).all()).value.length; // => 2
```

It reads everything, also what was written before it came.

</details>

Next: [Values that merge](06-values-that-merge.md)
