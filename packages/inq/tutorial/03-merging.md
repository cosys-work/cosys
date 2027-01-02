# 3. When many people write

Two devices can write about one thing while neither knows of the other. InQ keeps both records, and every device that holds the same records shows the same.
There are two ways to treat them, and a kind says which.

## Versions, and somebody chooses

This is what a kind does when it says nothing. Here two people change a note apart, and then share:

```ts
import { generateSigningKey } from '@cosys/crypto';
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
  type Kind,
} from '@cosys/inq';
import { z } from 'zod';

const open = (kinds: readonly Kind[]) =>
  InQ.open({
    engine: memoryEngine(),
    vault: memoryVault(),
    signer: signerOf(generateSigningKey()),
    door: () => null,
    ...kindsOf(kinds),
  });
const Note = kind('note@1', {
  body: z.object({ text: z.string() }),
  samples: [{ text: 'a' }, { text: 1 }],
});

const mailbox = new Mailbox(memoryKeeper(), new Uint8Array(32).fill(1));
const [laptop, phone] = [await open([Note]), await open([Note])];
const [onLaptop, onPhone] = [records(laptop, Note), records(phone, Note)];

await onLaptop.add({ entity: 'note:1', stamp: 1, body: { text: 'Milk' } });
await laptop.sync(mailbox);
await phone.sync(mailbox);

await onLaptop.replace({ entity: 'note:1', stamp: 2, body: { text: 'Milk, bread' } });
await onPhone.replace({ entity: 'note:1', stamp: 3, body: { text: 'Milk, tea' } });
await laptop.sync(mailbox);
await phone.sync(mailbox);
await laptop.sync(mailbox);

const both = await onLaptop.latest('note:1');
both.value?.body.text; // => 'Milk, tea'
both.others.map((r) => r.body.text); // => ['Milk, bread']
```

`value` is the one with the highest stamp, the same on every device, and `others` are those that nobody has replaced either. Show them when there are any. The next
`replace` takes the place of all of them, and that is the choice:

```ts
await onPhone.replace({ entity: 'note:1', stamp: 4, body: { text: 'Milk, bread, tea' } });
(await onPhone.latest('note:1')).others; // => []
```

`heads` and `versions` give the same over raw records, for a concept without a kind at hand.

## Records that merge

Where nobody has to choose, a kind names an `archetype`, and `value` gives what the records of an entity come to. The order in which they came makes no difference:

```ts
import { parts, versioned } from '@cosys/inq';

const Stock = kind('stock@1', {
  body: z.object({ sold: z.int(), lowest: z.number(), tags: z.array(z.string()) }),
  samples: [{ sold: 1, lowest: 40, tags: ['new'] }],
  archetype: parts({ sold: 'monoidal', lowest: 'least', tags: 'algebraic' }),
});
const shop = await open([Stock]);
const stock = records(shop, Stock);
await stock.add({ entity: 'tea', stamp: 1, body: { sold: 2, lowest: 40, tags: ['green'] } });
await stock.add({
  entity: 'tea',
  stamp: 2,
  body: { sold: 3, lowest: 35, tags: ['green', 'loose'] },
});
(await stock.value('tea')).value; // => { sold: 5, lowest: 35, tags: ['green', 'loose'] }
```

| Archetype                      | What the records come to                               |
| ------------------------------ | ------------------------------------------------------ |
| `'monoidal'`                   | the sum                                                |
| `'algebraic'`                  | the greatest of numbers, and the union of lists        |
| `'least'`                      | the least of numbers                                   |
| `'any'`, `'every'`             | true once one record says so, or true while all do     |
| `'ranked'`                     | the body with the highest number in `rank`, whole      |
| `'numerical'`, `'categorical'` | all of them, in order                                  |
| `'ephemeral'`                  | the last, which may have ended                         |
| `versioned('categorical')`     | the latest version, with any written apart in `others` |
| `parts({ … })`                 | each part by its own archetype                         |

All but `ranked` work on a number or a flag, and on an object field by field.

Choose by what the records mean:

- **Something happened**, such as a sale: save a record for each, and let them add up. A counter that is replaced loses what was counted apart.
- **Something is so until it changes**, such as an address: use versions.
- **Something can only go one way**, such as "was ever opened": use `any`.

A kind with a merging archetype has no `replace`:

```ts
await stock.replace({ entity: 'tea', body: { sold: 0, lowest: 0, tags: [] } }); // throws PenError

const Address = kind('address@1', {
  body: z.object({ city: z.string() }),
  samples: [{ city: 'Patan' }],
  archetype: versioned('categorical'),
});
const book = records(await open([Address]), Address);
await book.add({ entity: 'ana', stamp: 1, body: { city: 'Patan' } });
await book.replace({ entity: 'ana', stamp: 2, body: { city: 'Thimi' } });
(await book.value('ana')).value; // => { city: 'Thimi' }
```

A merged value stays in memory, and is never written or sent. Devices send each other the records, and each works out the same value. To take back something that was added up, save a record that says so,
such as a sale of `-1`, or [forget](07-forgetting.md) the record.
