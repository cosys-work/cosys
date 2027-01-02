# 6. Sharing

Devices come to agree by passing records to each other, in any order and through any store. Nothing decides between them, and the store in the middle cannot
read what passes.

| You want                                           | Use                                                            |
| -------------------------------------------------- | -------------------------------------------------------------- |
| one person's devices to hold the same              | `sync` with a `Mailbox`: records and keys                      |
| several people or servers to hold the same records | `push` and `pull` with a `Remote`: records, and the keys apart |

## The door

`door` is asked about every record, whether it is written here or comes from elsewhere. It gives `null` to let it in, a text that says why it never may, or `NOT_YET` to have
it wait, such as until a grant has come. The signature was checked before it is asked, so `r.author` is the key that signed.

```ts
import { generateSigningKey, randomBytes } from '@cosys/crypto';
import {
  InQ,
  kind,
  kindsOf,
  Mailbox,
  memoryEngine,
  memoryKeeper,
  memoryVault,
  records,
  signerOf,
  type SealedLogOptions,
} from '@cosys/inq';
import { z } from 'zod';

const Note = kind('note@1', {
  body: z.object({ text: z.string() }),
  samples: [{ text: 'a' }, { text: 1 }],
});
const open = (o: Pick<SealedLogOptions, 'door' | 'signer' | 'stolen'>) =>
  InQ.open({ engine: memoryEngine(), vault: memoryVault(), ...kindsOf([Note]), ...o });

const roll = new Set<string>();
const door: SealedLogOptions['door'] = (r) => (roll.has(r.author) ? null : 'not on the roll');

const ana = signerOf(generateSigningKey());
const strict = await open({ signer: ana, door });
await records(strict, Note).add({ entity: 'n', body: { text: 'hello' } }); // throws PenError
roll.add(ana.author);
(await records(strict, Note).add({ entity: 'n', body: { text: 'hello' } })).length; // => 64
```

Two rules keep devices together:

- **Every device answers alike** about the same record. A door that looks at the clock, a setting or the network makes devices hold different things.
- The door sees a sealed record as a stranger would: concept, author, stamp and refs, with no entity and no body.

`openFolder` lets in only what its own signer wrote, until you give it a `door`.

## One person's devices

```ts
// couchKeeper({ fetch, url }) or s3Keeper({ fetch, url }) in a real program.
const store = memoryKeeper();
const shared = randomBytes(32); // on both devices and nowhere else
const anyone = () => null;

const laptop = await open({ signer: ana, door: anyone });
const phone = await open({ signer: ana, door: anyone });
await records(laptop, Note).add({ entity: 'n:1', stamp: 1, body: { text: 'from the laptop' } });

const sent = await laptop.sync(new Mailbox(store, shared));
await phone.sync(new Mailbox(store, shared));
(await records(phone, Note).latest('n:1')).value?.body.text; // => 'from the laptop'
(await laptop.sync(new Mailbox(store, shared), sent.reached)).sent; // => 0
```

- `sync` goes both ways. Call it when the app opens, after writing and now and then. It is safe to repeat and to stop halfway.
- Keep `reached`, which is plain JSON, and give it to the next call, so that only what is new is asked for. Losing it costs one whole comparison.
- Everything a device holds goes with its key, so only devices that may read everything use one mailbox.
- What was forgotten on one device is closed on the others at their next `sync`, and its key leaves the mailbox.
- The `fetch` you pass signs in. InQ holds no password and no host.
- `mailbox.claim()` takes a store that nobody uses, and says whether it is this person's. Call it when a person sets up their store.

A large first `sync` brings the newest first. Pass `{ progress: ({ done, of }) => … }` as the third argument to show how far it is.

## A key for each device

With one key on all devices a lost phone cannot be shut out. Give each device a signing key of its own, and name them in a group:

```ts
import { changeOf, devicesOf, Groups, inEpoch, MEMBERSHIP, StolenKeys } from '@cosys/inq';

// A recovery key, written on paper. It begins the group, so that no device can speak for the others.
const onPaper = generateSigningKey();
const [onLaptop, onPhone] = [generateSigningKey(), generateSigningKey()];
const nameOf = (secret: Uint8Array) => signerOf(secret).author;

/** One device: what it knows of the group and of stolen keys, and its database. */
async function device(secret: Uint8Array) {
  const groups = new Groups((_, by) => by === nameOf(onPaper)); // which groups to believe
  const stolen = new StolenKeys((report) => groups.mayManage(report));
  const signer = signerOf(secret);
  const log = await open({ signer, door: (r) => groups.mayWrite(r), stolen });
  groups.learn(await log.scan({ concepts: [MEMBERSHIP] })); // what is held from before
  return { groups, stolen, log, secret };
}
const hers = await device(onLaptop);
const pocket = await device(onPhone);
const recovery = await device(onPaper); // open only while the paper is in use

const change = { concept: MEMBERSHIP, entity: 'devices', body: {} };
const begins = changeOf(null, { adds: [nameOf(onLaptop), nameOf(onPhone)] });
const [team = ''] = await recovery.log.append([{ ...change, stamp: 1, refs: begins }]);
await hers.log.pull(recovery.log.served());
await pocket.log.pull(recovery.log.served());

const box = memoryKeeper();
const mailFor = ({ groups, stolen, secret }: Awaited<ReturnType<typeof device>>) =>
  new Mailbox(box, { secret, members: devicesOf(groups, team, stolen) });
const now = hers.groups.now(team);
now?.members.size; // => 3
```

The group's id is the id of the record that began it. Every other record then names the group as its author knew it, with `inEpoch`:

```ts
if (now)
  await records(hers.log, Note).add({
    entity: 'n:1',
    stamp: 2,
    body: { text: 'from a device of her own' },
    refs: inEpoch(now),
  });
(await hers.log.sync(mailFor(hers))).standing; // => 'in'
(await pocket.log.sync(mailFor(pocket))).standing; // => 'in'
(await records(pocket.log, Note).latest('n:1')).value?.body.text; // => 'from a device of her own'
```

`standing` is `'in'`, `'waits'` until another device has handed this one the key of the mailbox, or `'out'` for one that was removed. Show the last two.

- `adds` lets a key write. `manages` also lets it change the group.
- Two managers can change a group apart. The next change knows both, and a removal wins over an adding that did not know of it.
- A record that names an old group is still let in, since whoever wrote it may not have heard. Compare its epoch with `groups.now(team)` where that matters.

## A lost phone

```ts
if (now) {
  const refs = changeOf(now, { removes: [nameOf(onPhone)] });
  await recovery.log.append([{ ...change, stamp: 3, refs }]);
}
await hers.log.pull(recovery.log.served());
const after = hers.groups.now(team);
after?.members.has(nameOf(onPhone)); // => false
if (after)
  await records(hers.log, Note).add({
    entity: 'n:2',
    stamp: 4,
    body: { text: 'after the loss' },
    refs: inEpoch(after),
  });
await hers.log.sync(mailFor(hers)); // makes a new key for the devices that are left

await pocket.log.sync(mailFor(pocket));
(await records(pocket.log, Note).latest('n:2')).value; // => null
```

The phone reads nothing newer, and still opens what it had. It is told of the removal by nothing that it can read, so its own `standing` may go on saying `'in'`. Change the password of the mailbox's server too: whoever has it can take things out.

## A stolen key

Someone who has a device's signing key can sign as that device. A manager, here the paper, reports the key and says which of its records count:

```ts
import { reportOf, STOLEN_KEY } from '@cosys/inq';

const thief = nameOf(onPhone);
const { counts } = await hers.log.signedBy(thief); // what is held by that key
if (after)
  await recovery.log.append(
    reportOf(thief, { counts }).map((refs) => ({
      ...{ concept: STOLEN_KEY, entity: 'devices', stamp: 5, body: {} },
      refs: [...refs, ...inEpoch(after)],
    })),
  );
await hers.log.pull(recovery.log.served());
hers.stolen.has(thief); // => true
```

- What that key signed and was held stays as it is. What comes later waits until a report counts it or refuses it.
- `signedBy(key).unsettled` are records that are held and no report names. Show them to a manager.
- A refused erasure no longer counts. The record opens again once its key is given back from [a backup](07-forgetting.md#back-up).
- A report is never taken back. The person goes on with a new key.

## Between people

`push` and `pull` carry records and no keys, so whoever pulls sees that there are records and cannot read them:

```ts
import { encrypted, memoryRemote } from '@cosys/inq';

// couchRemote({ fetch, url }) or s3Remote({ fetch, url }) in a real program.
const remote = encrypted(memoryRemote(), randomBytes(32));
await laptop.push(remote);

const bina = signerOf(generateSigningKey());
const theirs = await open({ signer: bina, door: anyone });
const pulled = await theirs.pull(remote);
pulled.taken; // => 1
const [id = ''] = (await theirs.scan({ concepts: ['note@1'] })).map((r) => r.id);
(await theirs.explain(id)).state; // => 'sealed'

const keys = await laptop.keys([id]); // send these over a channel that keeps them secret
(await theirs.accept(keys)).taken; // => 1
(await records(theirs, Note).latest('n:1')).value?.body.text; // => 'from the laptop'
```

- Keep `pulled.place`, and give it to the next `pull` from the same source.
- Look at `refused` and `waiting` too. What was refused or has to wait does not stop the rest.
- Another device can be pulled from in place of a store: `theirs.pull(laptop.served())`, where your app carries the calls.
- `interest: { concepts: ['note@1'] }` on `InQ.open` takes only some. `pulled.lacks` then says what the source does not have.
- Keep one database for each group of readers. InQ does not decide who may read what inside one.
