---
name: cosys-penlog
description: Keep records in an append-only database with @cosys/penlog, on Postgres, SQLite, DuckDB or RocksDB, shared through CouchDB or S3. Use when storing MACER records in tiles, syncing them through a server that cannot read them, asking SQL that no later record takes back, redacting a record by destroying its key, searching JSON, vectors, embeddings, time series or versions, computing on arrays and tensors, keeping images, audio or other files, or giving an agent tools to ask a log.
---

# @cosys/penlog

Records are added and never changed. Read the `standing` of an answer before its value: `settled` is
never taken back, and `as-held` may be.

## Set up

```ts
import Database from 'better-sqlite3';
import { engineSql, PenLog, sqlEngine } from '@cosys/penlog';

const file = new Database(':memory:');
for (const statement of engineSql('sqlite')) file.exec(statement);

const log = await PenLog.open({
  engine: sqlEngine({
    dialect: 'sqlite',
    run: async (text, params) => {
      const s = file.prepare(text);
      if (s.reader) return s.all(...params) as Record<string, unknown>[];
      s.run(...params);
      return [];
    },
  }),
  // Judges every record, whether it is written here or pulled: a reason, or null.
  door: (r) => (r.author === 'mallory' ? 'not on the roll' : null),
  // Fields that get a packed column. A value that does not fit is still kept exactly.
  shapes: {
    'reading@1': { degrees: 'int' },
    'passage@1': { v: { cells: 'f32', size: 2 } },
  },
});

const reading = (id: string, stamp: number, degrees: number) => ({
  id, // the hash of the content, in a real program
  concept: 'reading@1',
  author: 'ana',
  stamp,
  entity: 'sensor:1',
  refs: [],
  body: { degrees, place: 'roof' },
});

await log.append([reading('a', 1, 110), reading('b', 2, 190)]);
await log.append([reading('c', 3, 95)]);
await log.append([{ ...reading('a', 1, 110), body: 'forged' }]); // throws PenError

await log.scan({ entities: ['sensor:1'], ranges: { degrees: [100, null] } });
// => [{ id: 'a' }, { id: 'b' }]
```

## Read

```ts
import { buckets, containing, heads, means, nearest, within } from '@cosys/penlog';

await containing(log, 'reading@1', { place: 'roof', degrees: 190 });
// => { standing: 'settled', value: [{ id: 'b' }] }

const daily = { concept: 'reading@1', path: 'degrees', every: 10 };
await buckets(log, daily);
// => { standing: 'settled', value: [{ at: 0, count: 3, least: 95, greatest: 190 }] }
(await means(log, daily)).standing; // => 'as-held'
// A record may hold a list, one number each `step`, up to its stamp. Say `step` (a path or a number) to read it.

const passage = (id: string, v: number[]) => ({
  ...reading(id, 4, 0),
  concept: 'passage@1',
  body: { v },
});
await log.append([passage('p', [1, 0]), passage('q', [0, 1])]);
const near = { concept: 'passage@1', path: 'v', to: [1, 0] };
await within(log, { ...near, distance: 0.5 });
// => { standing: 'settled', value: [{ id: 'p', distance: 0 }] }
await nearest(log, { ...near, k: 1 });
// => { standing: 'as-held', value: [{ id: 'p' }], cut: { size: 2 } }

await log.append([{ ...reading('d', 5, 112), refs: [{ role: 'supersedes', target: 'a' }] }]);
(await heads(log, { concept: 'reading@1', entity: 'sensor:1' })).value.map((r) => r.id);
// => ['b', 'c', 'd']
```

Series, vectors, arrays and searches by meaning read every version. `current: true` leaves out what another record
supersedes, as held, and `asOf` answers as of a stamp. The first search by value, list item or entity is slow, since the
lists it goes by are made in memory then. `filters: false` saves faster, without small filters on disk for a large log.

## Reports

`flatFrontier` gives the latest version of every entity of a concept as one flat table, as of a time if you give one.
A version is out of date once another that is held says it `supersedes` it, whatever its stamp and whichever came first.
A value inside another gets a column of its own, such as `home.city`.

```ts
import { csvOf, exported, flatFrontier } from '@cosys/penlog';

const report = await flatFrontier(log, { concept: 'reading@1', asOf: 5 });
report.standing;
// => 'as-held'
csvOf(report.value).split('\r\n')[0]?.startsWith('_entity,_id,_author,_updated,_tips');
// => true
const made = await exported(log, { concept: 'reading@1', asOf: 5 }, 'parquet'); // or 'csv'
made.value.name.startsWith('reading@1-head-5-');
// => true
```

`_updated` is the version's stamp. Two people can change an entity apart, and then `_tips` is more than 1. The report
shows one of them, the same on every device: the one with the most versions behind it, then the latest stamp, then
the greatest id. `frontier: 'tips'` shows them all. A file's name says which records it was read from, so the same
records make the same file.

A late version can still replace one, so a report is `as-held`. For one that stays as it is, read a snapshot:
`flatFrontier(await log.asOf(point), ..)`. In SQL, a table with `frontier: 'head'` or `'tips'` holds only the
latest versions, and asked `under` a close it is exact.

## Follow links

Records name each other by role, so a log is a graph. `LogGraph` gives a graph engine the ids, kinds and links, and
none of what a record says, so a sealed log can be followed too.

```ts
import { LogGraph, memoryGraph } from '@cosys/penlog';

const graph = new LogGraph({ log, graph: memoryGraph() });
await log.append([
  { ...reading('g1', 1, 200), concept: 'step@1' },
  { ...reading('g2', 2, 201), concept: 'step@1', refs: [{ role: 'made-from', target: 'g1' }] },
  { ...reading('g3', 3, 202), concept: 'step@1', refs: [{ role: 'made-from', target: 'g2' }] },
]);
(await graph.reach({ ids: ['g3'], way: 'out', roles: ['made-from'] })).value;
// => ['g1', 'g2']
```

`way: 'in'` asks what a record affects. `links` goes one step, and `lineage` gives every link on the way. The answers are
settled. For an earlier point, pass `await log.asOf(point)` as `log`, with an empty graph. `typedbGraph` keeps the graph in
TypeDB, which does not encrypt its files and reports usage to its makers unless `diagnostics.reporting` is off.
`paths(log, { from, along, worth })` follows links with a weight: the `SHORTEST`, the `ROUTE` itself, or `WHY`.

## Arrays

A record can hold one block of a larger array, and say where it begins. `slice` joins the blocks inside a box.

```ts
import { contracted, elementwise, extremes, product, slice, sums } from '@cosys/penlog';

const heat = {
  concept: 'heat@1',
  axes: [
    { path: 'y', size: 2 },
    { path: 'x', size: 2 },
  ],
  cells: 'v',
};
await log.append([
  { ...reading('h', 8, 0), concept: 'heat@1', body: { y: 0, x: 0, v: [1, 2, 3, 4] } },
]);
const area = [
  [0, 2],
  [0, 2],
] as const;

const { value: square } = await slice(log, heat, area); // shape [2, 2], and what is missing or disputed
[...elementwise((c) => c * 1.8 + 32, square).data]; // => [33.8, 35.6, 37.4, 39.2]
[...contracted(square, square, [[1, 0]]).data]; // => [7, 10, 15, 22]

await extremes(log, heat, area); // => { standing: 'settled', value: { least: 1, greatest: 4 } }
await sums(log, heat, area, [0]); // => { standing: 'as-held', value: { shape: [2], missing: 0 } }
const all = { grid: heat, box: area };
await product(log, all, all, [[1, 0]]); // => { standing: 'as-held', value: { shape: [2, 2] } }
```

`elementwise`, `reduced` and `contracted` work in memory. `sums`, `extremes` and `product` read the log a share at a time. In
place of the usual sum of products, `MIN_SUM` gives shortest paths, `MAX_MIN` widest ones, and a `Ring` whatever you say.

A cell that no record gives, or that two records give differently, is `NaN`, and so is what is worked out from it. Blocks of
32 KiB or more go beside the log with `putBlock`, and `smaller` makes copies to zoom out to. `sparse` lists a block's few cells.

## Search by meaning

An embedding is a record too. It points at the record it was made from in a `made-from` ref, so it is
shared, sealed and redacted with it. You bring the model.

```ts
import { alike, embeddingsFor, similar, type Embedder } from '@cosys/penlog';

// A real one calls a model, on this device or behind a service. What it is given leaves the log.
const embedder: Embedder = {
  model: 'letters-1',
  size: 2,
  embed: async (texts) => texts.map((t) => ['a', 'o'].map((x) => t.split(x).length)),
};
const note = (id: string, text: string) => ({
  ...reading(id, 6, 0),
  concept: 'note@1',
  body: { text },
});
await log.append([note('n1', 'banana'), note('n2', 'foot')]);

const textOf = (r: { body: unknown }) => (r.body as { text: string }).text;
const drafts = await embeddingsFor(log, { embedder, concept: 'note@1', textOf });
await log.append(drafts.map((d, i) => ({ ...d, id: `e${i}`, author: 'ana' })));

const like = { embedder, concept: 'note@1', like: 'a papaya' };
await similar(log, { ...like, k: 1 });
// => { standing: 'as-held', value: [{ id: 'n1', part: 0 }] }
(await alike(log, { ...like, distance: 0.1 })).standing; // => 'settled'
```

Both take `entity`, `from`, `until` and `where`, which filter the records and not the embeddings. A long
record can give several texts, and `part` says which was near. Call `embeddingsFor` again until it gives
none. Spread `embeddingShapes(embedder)` into the log's `shapes`, or a search is slow.

`nearest` and `similar` measure every vector unless told how many: `measure: 500` first guesses by one bit
for each number, then measures the likeliest 500, and may miss some. On 100,000 clustered vectors of 128 numbers that took
5 to 9 ms in place of 45 to 73, and found all of the nearest 10 in 30 searches. `within` and `alike` always measure all.
A concept larger than the log's `memory` (64 MB) is searched by notes kept beside its tiles, with the same answers, unless
`entity` or `where` is given. A sealed log needs `copies` for that. On a server with Postgres and an open log,
`new PgVectors({ log, run, table })` uses pgvector, after the statements of `pgVectorSql(table)`, and may miss one.

## Tools for an agent

`agentTools` gives read-only tools with a name, a description, a JSON Schema and a `call`, which is what an
MCP server or a model provider's API takes. You say which concepts and fields the agent may see. Give
`entity` to tie it to one, and the agent cannot ask about another.

```ts
import { agentTools } from '@cosys/penlog';

const tools = agentTools({
  log,
  entity: 'sensor:1',
  concepts: {
    'reading@1': {
      about: 'A measurement.',
      fields: { degrees: { type: 'number', about: 'How warm it was.', unit: 'C' } },
    },
  },
  embedder, // adds a search by meaning
});
tools.map((t) => t.name);
// => ['describe_data', 'find_records', 'time_series', 'latest_values', 'value_changes', 'record_history', 'search_similar']

const asked = await tools[1]?.call({ concept: 'reading@1', where: { place: 'roof' } });
asked?.isError; // => true
asked?.text; // => '"where" has no field "place"; it takes degrees.'
```

Stamps must be milliseconds since 1970, and the agent sees them as ISO times. An answer says whether it can
still change, what was left out, and how many records were erased. A mistake in the input comes back as text
the agent can act on. Without `entity`, `sql` adds a tool that takes one `select`. Text inside a record can try to
give the agent orders. The tools tell it not to follow them, which is no guarantee, so be careful what else
that agent can do.

## Share

```ts
import { encrypted, memoryEngine, memoryRemote } from '@cosys/penlog';

// couchRemote({ fetch, url }) or s3Remote({ fetch, url }) in a real program.
const remote = encrypted(memoryRemote(), new Uint8Array(32).fill(7));
await log.push(remote);

const phone = await PenLog.open({ engine: memoryEngine(), door: () => null });
const { taken, place } = await phone.pull(remote);
taken; // => 14
(await phone.pull(remote, place)).taken; // => 0
```

Keep `place`, which is plain JSON, and give it to the next pull from the same source. That pull asks only for what
came since. A place that no longer fits, because either side was restored from a backup, costs a full list and misses nothing. S3 is always listed whole.

Another device can be pulled from too. Your app carries the calls between the two, and decides who may ask:

```ts
const direct = await phone.pull(log.served());
(await phone.pull(log.served(), direct.place)).taken; // => 0
```

## Snapshots

A snapshot is a name for a point in the log. Tiles never change, so naming one copies nothing.

```ts
import { orderOf } from '@cosys/penlog';

const point = await log.snapshot('before the import');
const past = await log.asOf(point); // reads as the log did, whatever is written or cut later
await past.scan({ concepts: ['reading@1'] });

const theirs = await phone.asOf(await phone.point());
orderOf(await past.ids(), await theirs.ids()); // 'same', 'contains', 'within' or 'apart'
```

A point belongs to one device. Two devices' snapshots are compared by which contains the other, and they stand
apart when each has something the other lacks. In a sealed log a snapshot is read with the keys held now, so a
redaction closes it too.

### Comparing large sets

`orderOf` needs both sets in one place. For sets too large to send, ask the other device instead:

```ts
import { differenceOfLargeSets, LargeSet, orderOfLargeSets } from '@cosys/penlog';

const mine = LargeSet.of(await past.ids());
const other = LargeSet.of(await theirs.ids()); // on the other device, reached through your app
await orderOfLargeSets(mine, other); // 'same', 'contains', 'within' or 'apart'
const { mine: onlyMine, theirs: onlyTheirs } = await differenceOfLargeSets(mine, other);
```

One hash shows that two sets are the same. When much differs, Bloom filters find most of it in one exchange, and hashes
over ranges of ids then find exactly the rest. Of two sets of 100,000 ids, which are 6.7 MB as a list, one difference costs
27 KB, a hundred cost 324 KB, and 10,000 on each side cost 1.4 MB. When nearly everything differs it saves nothing.

## Taking only some

A log takes everything unless it is given an interest. A record is taken when any one name in it fits: its concept, its
entity, or an id that one of its refs points at.

```ts
const some = await PenLog.open({
  engine: memoryEngine(),
  door: () => null,
  interest: { concepts: ['reading@1'] },
});
const got = await some.pull(log.served());
got.lacks; // => null
```

`lacks` names what this log takes and the source does not, so an empty answer is not mistaken for "there is none". It is
absent for a mailbox, which cannot say. Interests are ordered by containment: `covers(a, b)` says whether one takes all
that the other takes, and `joined(a, b)` is the least that contains both. A `place` stays good for a narrower interest. After a wider
one the next pull lists the source whole once.

- A tile comes whole, so a log may hold more than it asked for.
- Another log sends only the tiles that fit. From a mailbox every new tile is downloaded once to look inside.
- A sealed log cannot ask by entity, which is sealed. It always takes the records of keys, so an erasure reaches it. Someone who
  redacts a record moves only what they hold, so give them an interest in whatever is made from it.
- An interest tells whoever is asked what this device looks for.

## Files

A file is cut into pieces of 1 MiB. Each is encrypted and kept beside the log, and what opens them goes into a
record's body.

```ts
import { enginePieces, fileBytes, filesIn, putFile, sendFile } from '@cosys/penlog';

const here = enginePieces(memoryEngine()); // or over the log's own engine
const box = memoryRemote(); // a database or prefix of its own, never the one with the tiles

const picture = await putFile(here, new Uint8Array([137, 80, 78, 71]), 'image/png');
await log.append([
  { ...reading('photo', 7, 0), concept: 'photo@1', body: { of: 'the roof', file: picture } },
]);
await sendFile(here, box, picture); // => { sent: 1 }

const [photo] = await log.scan({ concepts: ['photo@1'] });
const [found] = filesIn(photo?.body);
if (found) await fileBytes([here, box], found, { start: 1, end: 4 }); // the first place that has it
```

`readFile` gives a file a piece at a time, and `keep: true` keeps here what came from elsewhere. Pieces are fetched
only when they are read. Write the record in a sealed log: its body holds the file's key, so redacting the
record makes the file unreadable. In a plain log whoever has the log can open it. A caption, a transcript or a
small picture is a record of its own, with a `made-from` ref to the file's record.

The pieces themselves stay where they are after a redaction, as bytes nobody can open. An engine never deletes, so
give `putFile` a store of your own when files must be cleared to save space.

## Redact

Several programs may have one sealed log open, and should share the store for `copies`. A sealed log seals each record's entity and body under a key of its own, which is kept in a vault apart
from the log. The concept, author, stamp and refs stay readable. To redact a record is to move its key to
the null group: the move is added to the log and the key is destroyed.

Everything in it is signed. An author is an Ed25519 public key in hex, and a record or a move that its
author did not sign is refused, whether it is written here or pulled.

```ts
import { generateSigningKey } from '@cosys/crypto';
import { kind, kindsOf, memoryVault, records, signerOf } from '@cosys/penlog';
import { z } from 'zod'; // or Valibot, ArkType or Effect: any standard schema

const ana = signerOf(generateSigningKey()); // or a signer that asks the phone's Keystore

// What a record of this kind holds, with samples of what it takes and refuses.
const Reading = kind('reading@1', {
  body: z.object({ degrees: z.number(), place: z.string() }),
  samples: [{ degrees: 20.5, place: 'roof' }, { degrees: 'warm' }],
});
const sealed = await PenLog.open({
  engine: memoryEngine(),
  vault: memoryVault(), // sqlVault({ run }) in a real program, in a file of its own
  signer: ana,
  door: (r) => (r.author === ana.author ? null : 'not on the roll'),
  ...kindsOf([Reading]), // the door reads each body with its kind
});
const draft = (stamp: number, degrees: number) =>
  Reading.draft({ entity: 'sensor:1', stamp, body: { degrees, place: 'roof' } });
const [first = '', second = ''] = await sealed.append([draft(1, 110), draft(2, 190), draft(3, 95)]);
// A key belongs to its record's author until it is moved. Then only the new owner may read or redact.
await sealed.move([second], { stamp: 3, to: 'archive' });
await sealed.handed([second]); // once the new owner has the keys that `handover` gives
await sealed.redact([second], { stamp: 4 }); // throws PenError
await sealed.redact([first], { stamp: 4 });
(await records(sealed, Reading).latest('sensor:1')).value?.body.degrees; // => 95
(await sealed.explain(first)).says; // => 'Its key was destroyed, so nobody can read it again.'
(await sealed.verify()).refused; // => []
const after = await containing(sealed, 'reading@1', { place: 'roof' });
[after.value.length, after.redacted.length, after.moved.length]; // => [1, 1, 1]
```

## SQL

Needs `@cosys/datafusion`, so the tests do not run this example:

```js
import { loadDataFusion } from '@cosys/datafusion';
import { Sql } from '@cosys/penlog';

const sql = new Sql({
  log,
  engine: loadDataFusion(process.env), // null where there is no addon
  schema, // a PrismQL schema: who may close each concept
  tables: {
    reading: {
      concept: 'reading@1',
      columns: {
        id: { path: '@id', type: 'text' },
        degrees: { path: 'degrees', type: 'int' },
      },
    },
  },
});

await sql.ask('select id from reading where degrees > 180'); // settled
await sql.ask('select count(*) n from reading'); // settled, n goes up
await sql.ask('select avg(degrees) a from reading'); // deferral: needs a close
await sql.ask('select avg(degrees) a from reading', { asHeld: true }); // as-held, names its cut
await sql.ask('select avg(degrees) a from reading', { under: 'december' }); // exact, once signed
```

## Rules

- Make an id the hash of the record's content. Otherwise the first record to arrive under an id wins.
- Give `append` many records at once, and call `cut` now and then.
- Check the author in `door`, and what a record holds with `...kindsOf(kinds)`, in any log. Both also judge what is pulled. A field the schema does not know is refused, and so is a delete by `@cosys/prismql` without `delete: true` on the kind, or without the [request it answers](../../../prismql/README.md#delete-at-a-request). A plain log wants `Kind.read(body)`. See [the README](../../README.md#say-what-a-record-holds).
- A sealed log's `door` cannot see inside. Without kinds, read each concept in `content`: `null` for one you do not know. Never change what a concept accepts: begin `reading@2`. A body `{ '@invalid': why }` could not be read: say so.
- Look at `refused` after a `pull`. A tile is taken whole or not at all.
- When people join and leave, judge authors with `Groups` in the door, `changeOf` for a change and `inEpoch` on every other record. Give it the groups you trust, since anyone can begin one, and `learn` the held `MEMBERSHIP` records when the log is opened. It says that an author belonged as of the epoch named, and not that they still do.
- Give a sealed log `stolen: new StolenKeys((r) => groups.mayManage(r))`, and keep one managing key off every device. When a key is stolen, append `reportOf(key, { counts })` with what `signedBy(key)` gives. What it signs later waits. Never let an app count such records by itself: a manager decides.
- When it matters which records count, such as those of somebody who was removed, seal them: `sealOf` lists them, the signers agree with `stampOf`, and `Seals` answers. `null` means not settled yet. Never show it as refused. Ask `mayAgree` before agreeing. The rules are provisional. To add one, pass `[{ name, judge }]` to `Seals` second: it can only refuse, and answers from the seal alone.
- When the grant that allows a record may still be on its way, have `door` return `NOT_YET`. An `append` then throws a `NotYetError`, and a `pull` lists the tile in `waiting` and asks for it again when given its `place`.
- On a server or on RocksDB, wrap the engine in `encryptedEngine({ under, key })` and keep the key in the system's keystore.
- Call `sql.ready()` when the app opens, and not before each question.
- To keep an answer on a screen up to date, hold one `sql.follow(query)` and call `next()` after records came. When it says `anew`, drop every row of before: some of them may have been redacted.
- To save a change made on a screen, append what `edited(log, table, { id, set, stamp })` gives. Do not build the new version from the row, which may show only part of the record. When it throws that a later version is held, show that one.
- For a screen that searches by what is in the records, name a [table of versions](../../README.md#tables-of-versions) and call its `follow()` after every write. Give it an encrypted file of its own, and never write to it. With a PrismQL schema, `versionedReads` makes them all, and `offers: { drizzle: drizzleWith(sqlite) }` reads them [with Drizzle or Prisma](../../README.md#read-them-with-drizzle-or-prisma).
- To take away content for good, redact every version that holds it. For large bodies that change a little at a time, use [`withDiffs` and `diffRecords`](../../README.md#versions-that-hold-only-what-changed). Versions after a redacted one stay readable.
- When someone doubts a row, `sql.derive(query, { where: row })` gives every way it came about, and `readAs` reads them through a semiring. `sql.why(query, row)` also takes a `having`, and is slow. To answer only from people a reader trusts, read `writtenBy(log, authors)`.
- To write and read through a schema with access rules, [give the log to PrismQL](../../README.md#create-and-ask-with-prismql).
- Never turn a deferral into an empty result. Show that it waits, or ask with `asHeld`.
- `text` columns take any value as JSON. A number with a fraction is `real`, from `@cosys/datafusion` 0.3.
- Give a sealed log a second store as `copies`, so that a start does not open every record again. Never give it the log's own.
- Give `PenLog.open` a `vault` for anything a person may ask to have erased: that makes it a sealed log. A plain log cannot redact.
- Name a kind's `archetype` when its records merge: `'monoidal'` adds up, `'algebraic'` takes the greatest or the union, `'least'`, `'any'`, `'every'` and `'ranked'` (highest `rank`) join their own way, `versioned(…)` keeps the latest, `product({…})` does each part its own way. `records(log, Kind).value(entity)` then gives the value, a SQL table with `merged` holds it for every entity, and only a versioned kind has `replace`.
- To pass a sealed log between one person's devices, call `log.sync(new Mailbox(couchKeeper({ fetch, url }), key), reached)` and keep the `reached` it gives. It carries the keys too, which `push` does not.
- So that a lost device reads nothing newer, give each device its own signing key in a group, and the mailbox `{ secret, members: devicesOf(groups, group, stolen) }` in place of a key. `standing` is `'waits'` until another device has handed it the key.
- Back up with `log.backUp(new Backup(keeper, key), Date.now())` each day and `log.restore(backup)`. Never copy the vault's file: an old copy brings back what was erased. Erased records stay in a backup for 31 days.
- Answer a request to erase with `redact`, then `receiptOf(log, ids, { stamp, answers, backupDays: backup.days })`, and append what it gives. Call it a receipt, never a proof.
- Show `redacted` and `moved` with an answer that has them: those records exist, and it went without them.
- Give what is made from a record, such as an embedding or a transcript, a `made-from` ref. Look at `left` after a `move` or a `redact`.
- Wait for `putFile` or `putBlock` before you append the record that names it. Never show or log its `fileKey`.
- Before an embedder sends text to a service, ask whether that text may leave the device.
- Tie an agent's tools to one `entity` when it works for one. Never pass on a field the agent need not see.
- After a `move`, send `handover` to the new owner over a secret channel, and call `handed` once they have it.
- Bundle RocksDB with a desktop app and offer Postgres or SQLite later, through `copyStore`. Use SQLite on a phone and DuckDB for data analysis. CouchDB and S3 are mailboxes and never hold a log.
- Never put a name in a ref's target or a commitment. Neither is sealed.
- Refuse in `door` any key that is not on the roll. A sealed log has checked the signature by then; a plain log checks none.
- Ask before keeping sensitive records in it. A stolen signing key can redact what it owns until it is reported, and only a backup brings the keys back.
- One log for each audience. Whoever can read the log can read all of it.
- Hold a new engine to `engineLaws` and a new remote to `remoteLaws`, from `@cosys/penlog/testing`.

More: [README](../../README.md).
