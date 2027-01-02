---
name: cosys-inq
description: Build an app's storage on @cosys/inq, an append-only database that is encrypted and signed, works offline and syncs without a server that decides. Use when defining kinds of records, writing, reading, searching or merging them, choosing an engine, syncing a person's devices, shutting out a lost one, erasing a record for good, backing up, answering a request to erase, asking SQL, or giving an agent tools to ask with.
---

# @cosys/inq

Records are added and never changed. A new one takes the place of an old one, and the old one stays readable until it is forgotten on purpose. Devices that write
apart come to agree once they share.

Three things differ from other databases, and most mistakes come from missing one:

1. **Every answer has a `standing`.** `settled` is never taken back by a later record. `as-held` is right for what this device holds now.
2. **Two people can write apart.** `latest` then has `others`. Show them, or use a kind that merges.
3. **What a kind takes never changes.** For another shape begin `name@2`.

## Write and read

```ts
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { generateSigningKey, randomBytes } from '@cosys/crypto';
import { kind, records, signerOf } from '@cosys/inq';
import { openFolder } from '@cosys/inq/node';
import { z } from 'zod';

const Reading = kind('reading@1', {
  body: z.object({ degrees: z.number(), place: z.string() }),
  samples: [{ degrees: 20.5, place: 'roof' }, { degrees: 'warm' }], // one it takes, one it refuses
});

const signer = signerOf(generateSigningKey()); // made once, kept in the system's keystore
const db = await openFolder(mkdtempSync(join(tmpdir(), 'inq-')), {
  key: randomBytes(32), // the same
  kinds: [Reading],
  signer,
});

const readings = records(db, Reading);
const first = await readings.add({
  entity: 'sensor:1', // what it is about: an id, never a name
  stamp: 1, // milliseconds; now when left out
  body: { degrees: 11, place: 'roof' },
});
await readings.replace({ entity: 'sensor:1', stamp: 2, body: { degrees: 19, place: 'roof' } });

(await readings.latest('sensor:1')).value?.body.degrees; // => 19
(await readings.latest('sensor:1', { asOf: 1 })).value?.body.degrees; // => 11
(await readings.history('sensor:1')).value.length; // => 2
await readings.add({ entity: 'sensor:1', body: { degrees: 'hot', place: 'roof' } as never }); // throws PenError
```

- `add` saves one and gives its id. `addAll` saves many together and is much quicker.
- `replace` takes the place of the latest. Give the whole body.
- `all({ entity, from, to, where })` gives old versions too. For a list of the latest of each, use `latestSince(null)`, and then `latestSince(point)`.
- `watch(next)` keeps a screen up to date: add `shown`, take away `hidden`. It gives a function that stops it.
- `refs: [{ role, target }]` links a record to others by id.

## Open it elsewhere

`openFolder` needs Node 22.13 or later. Anywhere else, give `InQ.open` an engine and a vault:

```ts
import { InQ, kindsOf, memoryEngine, memoryVault, type Kind } from '@cosys/inq';

const open = (kinds: readonly Kind[]) =>
  InQ.open({
    engine: memoryEngine(), // sqlEngine, pgEngine or kvEngine in an app
    vault: memoryVault(), // sqlVault, in a file of its own
    signer,
    door: () => null, // judges each record: null, a reason, or NOT_YET
    ...kindsOf(kinds),
  });
```

| Where   | Engine                                   | Before it                           |
| ------- | ---------------------------------------- | ----------------------------------- |
| phone   | `sqlEngine({ dialect: 'sqlite', run })`  | run each of `engineSql('sqlite')`   |
| server  | `pgEngine({ run })`                      | run each of `engineSql('postgres')` |
| RocksDB | `kvEngine({ getMany, entries, putAll })` |                                     |
| tests   | `memoryEngine()`, `memoryVault()`        |                                     |

`run(text, params)` runs one statement and gives its rows. For the vault's file run `vaultSql()` on every connection. Wrap an engine in `encryptedEngine({ under, key })` and
a vault in `encryptedVault({ under, key })`, so that the disk shows nothing.

## Ask

```ts
import { buckets, containing, latest, means, nearest, paths, SHORTEST } from '@cosys/inq';

const roof = await containing(db, 'reading@1', { place: 'roof' });
roof.standing; // => 'settled'
roof.value.length; // => 2

const series = { concept: 'reading@1', path: 'degrees', every: 10 };
(await buckets(db, series)).value; // => [{ at: 0, count: 2, least: 11, greatest: 19 }]
(await means(db, { ...series, current: true })).value[0]?.mean; // => 19
(await latest(db, series)).value.map((p) => p.value); // => [19]
```

| To find                             | Use                                                                          |
| ----------------------------------- | ---------------------------------------------------------------------------- |
| by what a body holds                | `containing(db, concept, pattern)`                                           |
| numbers over time                   | `points`, `buckets`, `means`, `latest`                                       |
| by distance between vectors         | `nearest(db, { concept, path, to, k })`, `within(db, { …, distance })`       |
| what links lead to                  | `paths(db, { from, along: { concept, from, to, weight }, worth: SHORTEST })` |
| a flat report                       | `flatFrontier`, `csvOf`, `exported`                                          |
| for a screen that sorts and filters | `VersionedTables`, and ordinary SQL on SQLite                                |
| an answer that says if it is final  | `Sql`, with `@cosys/datafusion`                                              |

Every reader takes `await db.asOf(await db.snapshot('name'))` in place of `db`, and then answers as of that point. Old versions are read too, unless you ask for `current: true`
or use `latest`, `flatFrontier` or a table.

## Merge

When many devices write about one thing and nobody has to choose, name how the records merge:

```ts
import { parts } from '@cosys/inq';

const Offer = kind('offer@1', {
  body: z.object({ price: z.number(), sold: z.boolean(), views: z.int() }),
  samples: [{ price: 40, sold: false, views: 1 }],
  archetype: parts({ price: 'least', sold: 'any', views: 'monoidal' }),
});
const offers = records(await open([Offer]), Offer);
await offers.add({ entity: 'bike', stamp: 1, body: { price: 40, sold: false, views: 2 } });
await offers.add({ entity: 'bike', stamp: 2, body: { price: 35, sold: true, views: 3 } });
(await offers.value('bike')).value; // => { price: 35, sold: true, views: 5 }
```

`'monoidal'` adds up. `'algebraic'` takes the greatest number or the union of lists. `'least'`, `'any'` and `'every'` do what they say. `'ranked'` takes the whole body with the
highest `rank`. `versioned('categorical')` keeps the latest. A kind that names any other archetype has no `replace`. A kind that names none has it, and has no `value`.

## Level a person's devices

```ts
import { Mailbox, memoryKeeper } from '@cosys/inq';

const [laptop, phone] = [await open([Reading]), await open([Reading])];
const box = new Mailbox(memoryKeeper(), randomBytes(32)); // couchKeeper({ fetch, url }) or s3Keeper in an app
await records(laptop, Reading).add({
  entity: 'sensor:2',
  stamp: 1,
  body: { degrees: 7, place: 'hall' },
});
const { reached } = await laptop.sync(box); // keep `reached`, and give it to the next sync
await phone.sync(box);
(await records(phone, Reading).latest('sensor:2')).value?.body.degrees; // => 7
(await laptop.sync(box, reached)).standing; // => 'in'
```

- `sync` carries the keys too, so only devices that may read everything use one mailbox. `push` and `pull` with a `Remote` carry records without keys, for other people:
  hand keys over with `keys(ids)` and `accept(keys)`.
- **To be able to shut out a lost device**, give each a signing key of its own, in a group:

```js
const groups = new Groups((group, by) => by === recoveryKey); // which groups to believe
const stolen = new StolenKeys((report) => groups.mayManage(report));
const db = await openFolder(folder, {
  key,
  kinds,
  signer,
  stolen,
  door: (r) => groups.mayWrite(r),
});
groups.learn(await db.scan({ concepts: [MEMBERSHIP] })); // each time it is opened

// The recovery key begins the group. It is on paper, and not on a device.
const change = { concept: MEMBERSHIP, entity: 'devices', stamp: Date.now(), body: {} };
const [team] = await recovery.append([
  { ...change, refs: changeOf(null, { adds: [laptop, phone] }) },
]);

// Every other record names the group as its author knows it, or the door refuses it.
await records(db, Reading).add({ entity, body, refs: inEpoch(groups.now(team)) });
const mailbox = new Mailbox(keeper, { secret, members: devicesOf(groups, team, stolen) });

// Lost: remove it, and sync. It reads nothing newer.
await recovery.append([{ ...change, refs: changeOf(groups.now(team), { removes: [phone] }) }]);

// Stolen: also report its key, with the records by it that count.
const { counts } = await db.signedBy(phone);
await recovery.append(
  reportOf(phone, { counts }).map((refs) => ({
    ...change,
    concept: STOLEN_KEY,
    refs: [...refs, ...inEpoch(groups.now(team))],
  })),
);
```

`standing` of a `sync` is `'in'`, `'waits'` until another device has handed over the key of the mailbox, or `'out'`. Show the last two.

## Forget, and back up

```ts
import { Backup, ErasureReceipt, receiptOf } from '@cosys/inq';
import { folderKeeper } from '@cosys/inq/node';

// A folder on another disk, under a key kept away from this device.
const backup = new Backup(
  folderKeeper(mkdtempSync(join(tmpdir(), 'inq-backup-'))),
  randomBytes(32),
);
(await db.backUp(backup, Date.now())).keys; // => 2
(await backup.check()).keys; // => 2

const { left } = await db.redact([first], { stamp: 3 });
left; // => []
(await db.explain(first)).state; // => 'redacted'
(await containing(db, 'reading@1', { place: 'roof' })).redacted; // => [first]
db.close();
```

- `redact` destroys the record's key on this device, and on others when they sync. The concept, author, stamp and refs stay.
- What says it was `made-from` a record is forgotten with it. `left` names what belongs to somebody else and can still be read.
- To erase a thing, redact every id in `history(entity)`, for each of your kinds.
- `restore(backup)` brings the records and keys into a new, empty database. What was forgotten can be got back for 31 days after the next backup.
- To answer a request to erase, put `ErasureReceipt` among the kinds, and append `await receiptOf(db, ids, { stamp, answers: requestId, backupDays: backup.days })`.

```ts
const asked = await open([Reading, ErasureReceipt]);
const own = records(asked, Reading);
const about = await own.add({ entity: 's', stamp: 1, body: { degrees: 1, place: 'bed' } });
const request = await own.add({ entity: 's', stamp: 2, body: { degrees: 0, place: 'erase' } });
await asked.redact([about], { stamp: 3 });
const receipt = await receiptOf(asked, [about], {
  stamp: 4,
  answers: request, // a record that holds the request
  backupDays: backup.days,
});
receipt.body; // => { outcome: 'complete', backupDays: 31 }
await asked.append([receipt]);
```

## A table for a screen

```ts
import { VersionedTables } from '@cosys/inq';
import Database from 'better-sqlite3';

const file = new Database(':memory:'); // a file of its own, encrypted with SQLCipher
const tables = new VersionedTables({
  log: phone,
  run: async (text, params) => {
    const s = file.prepare(text);
    if (s.reader) return s.all(...params) as Record<string, unknown>[];
    s.run(...params);
    return [];
  },
  tables: {
    reading: {
      concept: 'reading@1',
      columns: {
        place: { path: 'place', type: 'text' },
        degrees: { path: 'degrees', type: 'int' },
      },
      foundBy: [['place']],
    },
  },
});
await tables.follow(); // at the start, and after every write or sync
file.prepare("select entity, degrees from reading where place = 'hall'").all();
// => [{ entity: 'sensor:2', degrees: 7 }]
```

`reading` has the versions in force and `reading_versions` all. Only read them. With a PrismQL schema, `versionedReads` gives them typed, through `drizzleWith` of
`@cosys/inq/drizzle` or `prismaWith` of `@cosys/inq/prisma`.

## SQL that says what can change

It needs `@cosys/datafusion`, a native addon, so this is not run by the tests:

```js
const sql = new Sql({ log: db, engine: loadDataFusion(process.env), tables });
await sql.ready(); // once, when the app opens
await sql.ask('select entity from reading where degrees > 15'); // kind 'response', settled
await sql.ask('select avg(degrees) a from reading'); // kind 'deferral': a later record could change it
await sql.ask('select avg(degrees) a from reading', { asHeld: true }); // the answer so far
await sql.why(query, row); // a least set of records that gives this row
readAs(await sql.derive(query), SETS); // every way to each row; also COUNTED, trusting(authors)
```

Look at `kind` before `rows`. `count`, `min` and `max` are settled as bounds. `sum`, `avg`, `limit`, outer joins and windows need `asHeld`, and so does a table with `frontier` or `merged`.
`derive` can give a `refusal`, so look at its `kind` too.

## Tools for an agent

```ts
import { agentTools } from '@cosys/inq';

const tools = agentTools({
  log: phone,
  entity: 'sensor:2', // it can ask about nothing else
  concepts: {
    'reading@1': {
      about: 'A measurement.',
      fields: { degrees: { type: 'number', about: 'How warm it was.', unit: 'C' } },
    },
  },
});
const found = await tools.find((t) => t.name === 'find_records')?.call({ concept: 'reading@1' });
found?.isError; // => false
```

Each has `name`, `description`, `inputSchema` and `call`, for an MCP server or a provider's API. They only read. Stamps have to be milliseconds since 1970.

## Rules

Records

- Put no name and nothing private in a concept, or in a ref's role or target. They can be read in a sealed record, with the author and the stamp, and stay after a redaction.
- Give every record that is made from another, such as a summary, an embedding or a thumbnail, a `made-from` ref.
- Never change what `reading@1` takes. Begin `reading@2` and keep both among the kinds. Save `describedKinds(kinds)` in a file, and let a test expect `changedKinds(kinds, saved)` to be `[]`.
- Mark a kind `agentic` when a model reads its text or wrote it. Mark one `plain` only when it is about nobody: a plain record can never be forgotten.
- To count what happened, add a record for each and merge them. Never `replace` a counter.
- For a body of some kilobytes that changes a little at a time, wrap the kind in `withDiffs` and use `diffRecords` in place of `records`. A kind in use begins a new version for this.

Answers

- Say "so far" beside an `as-held` number. Never show a deferral as an empty list.
- Show `others` when there are any, and let the next `replace` settle them.
- When a record is missing, show what `explain(id)` says.
- Show that an answer went without the records in `redacted` and `moved`.

Devices

- The `door` has to answer alike on every device. Use no clock, setting or network in it. It cannot see inside a record.
- After a `pull` look at `refused` and `waiting`, and after a `sync` at the same in `pulled`. Keep `place` and `reached`.
- Give each device a signing key of its own, and keep the recovery key on none of them.
- Keep one database for each group of readers. InQ does not decide who may read what inside one.

Keeping

- Keys belong in the system's keystore. Without them nothing can be read again. Never log one.
- Keep the vault in a file of its own, and back up with `Backup`. A copied vault brings back what was forgotten.
- Programs on one device may share a database. Where you choose the engines yourself, they share one `copies` store too.
- Give `InQ.open` a `copies` engine, never the one of the records, and call `while (await db.warm());` when the app is idle.
- Never call an erasure receipt a proof.
- If the app also installs `@cosys/penlog`, give it the version that InQ names. Two copies open each other's logs wrongly.

The guide and a reference of every name come with the package, in `node_modules/@cosys/inq/tutorial`. They are also
[on GitHub](https://github.com/cosys-work/cosys/tree/main/packages/inq/tutorial).
