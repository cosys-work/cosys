# 3. Two devices

Ana and Bina each have a phone. Both write while they are apart, and later the phones meet. No server decides who was right.

```ts
import { generateSigningKey, randomBytes } from '@cosys/crypto';
import { versioned } from '@cosys/meta';
import { kind, kindsOf, memoryEngine, memoryVault, PenLog, records, signerOf } from '@cosys/penlog';
import { z } from 'zod';

const Reading = kind('reading@1', {
  body: z.object({ degrees: z.number() }),
  archetype: versioned('categorical'),
  samples: [{ degrees: 21.5 }, {}],
});
const [ana, bina] = [signerOf(generateSigningKey()), signerOf(generateSigningKey())];
const roll = new Set([ana.author, bina.author]);

const phoneOf = (signer: typeof ana) =>
  PenLog.open({
    engine: memoryEngine(),
    vault: memoryVault(),
    signer,
    door: (r) => (roll.has(r.author) ? null : 'not on the roll'),
    ...kindsOf([Reading]),
  });
const [hers, his] = [await phoneOf(ana), await phoneOf(bina)];
```

The `door` judges every record, whether it is written here or arrives. By the time it is asked, the signature was checked, so `author` is who wrote it. Say who may write, and refuse the rest.

## A mailbox between them

A remote passes records on. It can be CouchDB or S3, and `encrypted` keeps its keeper from reading anything.

```ts
import { encrypted, memoryRemote } from '@cosys/penlog';

// couchRemote({ fetch, url }) or s3Remote({ fetch, url }) in a real program.
const box = encrypted(memoryRemote(), randomBytes(32)); // both phones have this key

const id = await records(hers, Reading).add({ entity: 'sensor:1', stamp: 1, body: { degrees: 21 } });
await hers.push(box);
const { taken, place } = await his.pull(box);
taken; // => 1
```

Keep `place` and give it to the next pull, which then asks only for what is new.

Bina has the record and cannot open it yet. The record's key goes apart from it, over a channel that your app trusts.

```ts
(await his.explain(id)).state; // => 'sealed'
await his.accept(await hers.keys([id]));
(await his.explain(id)).state; // => 'open'
```

For the devices of one person there is a shorter way, where the keys travel along: [chapter 5](05-a-family-of-devices.md).

## Both change it

```ts
await records(hers, Reading).replace({ entity: 'sensor:1', stamp: 2, body: { degrees: 22 } });
await records(his, Reading).replace({ entity: 'sensor:1', stamp: 3, body: { degrees: 19 } });

const meet = async () => {
  for (const log of [hers, his]) await log.push(box);
  for (const log of [hers, his]) await log.pull(box, log === his ? place : undefined);
  const idsOf = async (log: typeof hers) => (await log.scan({})).map((r) => r.id);
  await his.accept(await hers.keys(await idsOf(hers)));
  await hers.accept(await his.keys(await idsOf(his)));
};
await meet();

const onHers = await records(hers, Reading).latest('sensor:1');
const onHis = await records(his, Reading).latest('sensor:1');
[onHers.value?.body.degrees, onHis.value?.body.degrees]; // => [19, 19]
onHers.others.map((r) => r.body.degrees); // => [22]
```

Both phones show the same version, the one with the later stamp, and both have the other one in `others`. Nothing is lost and nobody was overruled in silence. A small mark on the screen when `others` has something in it is enough to start with.

Somebody looks at the sensor and settles it. `replace` takes the place of both.

```ts
await records(hers, Reading).replace({ entity: 'sensor:1', stamp: 4, body: { degrees: 20 } });
await meet();
const settled = await records(his, Reading).latest('sensor:1');
[settled.value?.body.degrees, settled.others.length]; // => [20, 0]
```

## What a pull tells you

- `taken` is how many records came in.
- `refused` names tiles that were turned away, with the reason. Look at it: a tile comes in whole or not at all.
- `waiting` names tiles that may come in later, for instance because they hold a concept that only a newer version of your app knows. They are asked for again when you pass `place`.

A pull can be repeated, cut short or done in any order. The result is the same.

## Try it

Chandra is not on the roll and writes a reading. What does Ana's phone say when it arrives?

<details><summary>Answer</summary>

```ts
const chandras = await PenLog.open({
  engine: memoryEngine(),
  vault: memoryVault(),
  signer: signerOf(generateSigningKey()),
  door: () => null,
  ...kindsOf([Reading]),
});
await records(chandras, Reading).add({ entity: 'sensor:1', stamp: 5, body: { degrees: 99 } });
const pulled = await hers.pull(chandras.served()); // straight from another device
pulled.taken; // => 0
pulled.refused[0]?.why.includes('not on the roll'); // => true
```

</details>

Next: [Forgetting](04-forgetting.md)
