# 4. Forgetting

A log that never changes has to be able to forget. Each record is encrypted under a key of its own, which is kept in the vault, apart from the log. Destroy the key and nobody can read the record again, while the log stays whole.

```ts
import { generateSigningKey } from '@cosys/crypto';
import {
  containing,
  ErasureReceipt,
  kind,
  kindsOf,
  memoryEngine,
  memoryRemote,
  memoryVault,
  PenLog,
  receiptOf,
  records,
  signerOf,
} from '@cosys/penlog';
import { z } from 'zod';

const Note = kind('note@1', {
  body: z.object({ text: z.string().min(1) }),
  samples: [{ text: 'a' }, { text: '' }],
});
const ana = signerOf(generateSigningKey());
const open = () =>
  PenLog.open({
    engine: memoryEngine(),
    vault: memoryVault(),
    signer: ana,
    door: (r) => (r.author === ana.author ? null : 'only Ana writes here'),
    ...kindsOf([Note, ErasureReceipt]),
  });
const [phone, tablet] = [await open(), await open()];

const notes = records(phone, Note);
const first = await notes.add({ entity: 'plan', stamp: 1, body: { text: 'meet at noon' } });
const second = await notes.add({ entity: 'plan', stamp: 2, body: { text: 'meet at one' } });

const box = memoryRemote();
await phone.push(box);
await tablet.pull(box);
const keys = await phone.keys([first, second]);
await tablet.accept(keys);
```

## Redact

```ts
await phone.redact([first], { stamp: 3 });
(await phone.explain(first)).state; // => 'redacted'
(await notes.history('plan')).value.map((r) => r.body.text); // => ['meet at one']
```

A redaction is a signed record too, so it travels. When the tablet hears of it, it destroys its own copy of the key.

```ts
await phone.push(box);
await tablet.pull(box);
(await tablet.explain(first)).state; // => 'redacted'
```

An old copy of the key no longer helps. The log knows that the record was erased and does not take it.

```ts
await tablet.accept(keys);
(await tablet.explain(first)).state; // => 'redacted'
(await tablet.scan({ ids: [first] })).map((r) => [r.concept, r.entity]); // => [['note@1', '']]
```

The concept, the author, the stamp and the refs stay, and everybody can read them. So never put a name or anything private in a ref's target or in the name of a concept.

## Answers say what they went without

```ts
const found = await containing(phone, 'note@1', { text: 'meet at one' });
found.value.length; // => 1
found.redacted.length; // => 1
```

A total that is lower than yesterday can then explain itself on the screen.

## What was made from it

A summary or an embedding says something of the record it was made from. Give it a `made-from` ref, and it goes with that record.

```ts
const Summary = kind('summary@1', { body: z.object({ text: z.string() }), samples: [{ text: 'a' }, {}] });
const desk = await PenLog.open({
  engine: memoryEngine(),
  vault: memoryVault(),
  signer: ana,
  door: () => null,
  ...kindsOf([Note, Summary]),
});
const note = await records(desk, Note).add({ entity: 'plan', body: { text: 'meet at noon' } });
const summary = await records(desk, Summary).add({
  entity: 'plan',
  refs: [{ role: 'made-from', target: note }],
  body: { text: 'a meeting' },
});
const { left } = await desk.redact([note], { stamp: 4 });
(await desk.explain(summary)).state; // => 'redacted'
left; // => []
```

`left` names records that were made from it and belong to somebody else. Only their owner can redact them, so ask.

## Answer the request

When somebody asks you to erase something, redact it and then sign what became of it.

```ts
const request = second; // the record in which somebody asked
const receipt = await receiptOf(phone, [first], { stamp: 5, answers: request, backupDays: 31 });
receipt.body; // => { outcome: 'complete', backupDays: 31 }
await phone.append([receipt]);
```

It says `partial` when something remains, and names it. Call it a receipt and not a proof, because nobody can show that no copy was kept.

## What this cannot do

- It does not reach a copy that somebody made outside PenLog, or what a person has already read.
- A device that has not synced can read the record until it does.
- A backup keeps an erased record until that backup is taken away: [chapter 7](07-before-you-ship.md).
- A kind marked `plain` is not encrypted, so its records can never be redacted. Use it for prices and timetables, and for nothing about a person.

To give a record to somebody else in place of destroying it, use `log.move`. The old owner can then no longer read it.

## Try it

Redact the second note as well, and ask the log what `plan` is now.

<details><summary>Answer</summary>

```ts
await phone.redact([second], { stamp: 6 });
const plan = await notes.latest('plan');
[plan.value, plan.redacted.length]; // => [null, 2]
```

</details>

Next: [A family of devices](05-a-family-of-devices.md)
