# @cosys/penlog

An append-only database. The kernel keeps MACER
records in tiles that never change. User space reads them with the part of SQL that only grows, and
with JSON, vector, array, time series and version reads.

- New to it? [The tutorial](tutorial/README.md) goes from a first log to what to set up before you ship, in seven short chapters.
- Looking for a name? [Every name](skills/cosys-penlog/references/names.md) has a line that says what it is.
- Working with a coding agent? Point it at [the skill](skills/cosys-penlog/SKILL.md), or run `npx cosyswork skills` to copy the skills of all the packages you have.

| To                     | Read                                                                                                                                                                                                                                                       |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| start                  | [Write and read](#write-and-read), [Say what a record holds](#say-what-a-record-holds), [Open a folder](#open-a-folder-and-use-it), [Engines](#engines)                                                                                                       |
| ask                    | [Other ways to read](#other-ways-to-read), [Reports](#reports), [Links](#links), [Arrays](#arrays), [Search by meaning](#search-by-meaning), [Tools for an agent](#tools-for-an-agent), [SQL](#sql), [PrismQL](#create-and-ask-with-prismql)               |
| merge and correct      | [Merge the records of one thing](#merge-the-records-of-one-thing), [Versions that hold only what changed](#versions-that-hold-only-what-changed), [Tables of versions](#tables-of-versions)                                                                |
| share                  | [Share](#share), [Level the devices of one person](#level-the-devices-of-one-person), [Who may write](#who-may-write), [Taking only some](#taking-only-some), [Snapshots](#snapshots), [Files](#files)                                                     |
| keep safe, and forget  | [Redact](#redact), [Back up](#back-up), [Answer a request to erase](#answer-a-request-to-erase), [When a key is stolen](#when-a-key-is-stolen), [Which records count](#which-records-count), [Limits](#limits)                                             |
| use it from Rust       | [In Rust](#in-rust)                                                                                                                                                                                                                                        |
| come from 1.3.3        | [From 1.3.3 to 1.4.0](#from-133-to-140)                                                                                                                                                                                                                    |

The `ts` examples below are one program, and this repository's tests run it. The comments show the
parts of each answer that matter.

## Write and read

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

Records given together share a tile, so give many at once. Calls made at the same time share a write to the
disk, and each still succeeds or fails alone. `log.cut(concept)` packs small tiles into
large ones. It erases nothing, so it uses more disk.

Give the log to PrismQL as its `store`, [plain or sealed](#create-and-ask-with-prismql).

`PenLog` is the class of [`@cosys/meta`](https://www.npmjs.com/package/@cosys/meta), which holds records in memory. Loading this
package gives its `open` a place to keep them, whichever of the two you import it from. What you give `open` says which kind of log it is:

- With a `vault`, every record is encrypted and signed, and can be redacted ([below](#redact)).
- Without one, records are kept as they are given.

`log.sealed` says which it was, and the type of the log follows from it. An engine that holds a sealed log is refused without its
vault, so a forgotten one is an error. A relay that only passes sealed records on gives `vault: null`.

For the views, models and laws of `@cosys/meta`, `PenLog.of(await log.scan({}))` is what the log holds now.

## Say what a record holds

A kind says what a record of one concept holds. Its schema can be of Zod, Valibot, ArkType, Effect or anything else that
follows [Standard Schema](https://standardschema.dev), and PenLog depends on none of them:

```ts
import { kind, kindsOf } from '@cosys/penlog';
import { z } from 'zod';

const Visit = kind('visit@1', {
  body: z.object({ minutes: z.number(), place: z.string().default('roof') }),
  samples: [{ minutes: 5 }, { minutes: 'long' }], // what it takes and what it refuses
});
const visits = await PenLog.open({
  engine: memoryEngine(),
  door: () => null, // who may write
  ...kindsOf([Visit]), // what a record may hold
});
const visit = (id: string, body: unknown) => ({ ...reading(id, 1, 0), concept: 'visit@1', body });

await visits.append([visit('v1', Visit.read({ minutes: 5 }))]); // with the default filled in
await visits.append([visit('v2', { minutes: 'long', place: 'roof' })]); // throws PenError
await visits.append([visit('v3', { minutes: 5, place: 'roof', by: 'ana' })]); // throws PenError
```

The door is asked first, and then the kind, about each record that is written here or pulled.

- A body with a field that the schema does not know is refused, and the reason names the field. Many schemas would leave it
  out without a word. `dropsUnknown: true` on the kind leaves it out.
- A plain log keeps a record as it was given, since its id was made of that. Give it what `read` gives back, with the
  defaults filled in. A [sealed log](#redact) does that itself.
- When a tile is pulled, a record that its kind refuses has the tile refused. One of a concept that is not known here has it
  wait, in `waiting`, until a version of the app that knows it pulls again.
- The schema has to answer at once, and read its own answer as the same again. One that throws refuses the record.
- A record that ends another has no body, as `delete` of `@cosys/prismql` writes it. It is refused, unless its kind has
  `delete: true`. In Rust that is `deletable()`.
- Any log, with kinds or without, refuses a record that `retracts` another and does not name one request that it `answers`. The request is a
  record as well, [on an administrative or legal basis](../prismql/README.md#delete-at-a-request). A grant is withdrawn without one. Read such a concept through
  PrismQL: the readers here, such as `heads`, leave out what was superseded, and still show what was ended.
- Changes of membership, seals and stamps need no kind. Their body is empty.

In Rust a kind is a type of yours that serde reads: `RecordKind::of::<Visit>("visit@1")`, and `Kinds` makes a door of them.

## Open a folder and use it

In Node 22.13 or later, one line opens a log that is encrypted, signed and can forget. It makes the folder when it is not there:

```js
import { openFolder } from '@cosys/penlog/node';

const log = await openFolder('./data', { key, kinds: [Reading], signer });
```

The `key` is 32 bytes from the system's keystore, and a kind says what its records hold ([below](#redact)). It takes
only what its own `signer` wrote, until you pass a `door` that lets others in. In Rust it is `Log::in_folder`.

`records(log, Reading)` then has what a screen needs, with the types of the schema:

- `add` and `replace` save a record. `replace` puts it in place of the latest of its entity, and `history` keeps both.
- `latest(entity)` gives one record and the `point` it was read at. A deleted record is never the latest. When two were written apart and nobody has chosen, the
  rest are in `others`. Asked again, it looks only at what was written since.
- `latest(entity, { at: point })` gives what this device had at a point of its log, such as a snapshot's. A record that was redacted since is closed there too.
- `latest(entity, { asOf: stamp })` gives what was in force at a time, by all that is held now. A correction written before then that came here later counts,
  which `at` does not know yet.
- `latestSince(point)` names the entities whose latest may have changed since a point, each with the latest it has now, and the point to ask with next.
  Keep that point, and a list of latest records is brought up after a restart by what was written since. `null` gives every entity.
- `all` gives every record that can be read here, and names those that are closed.
- `watch` tells a screen what to show, and then what each save, pull, redaction and key changes: rows to add in `shown`, and
  rows to take away in `hidden`.

When a record is not there, `log.explain(id)` says why. Its `state` is one of these, and stays the same between versions,
so an app can have its own words for each:

| State      | What it means                                                 |
| ---------- | ------------------------------------------------------------- |
| `open`     | It can be read here.                                          |
| `sealed`   | Its key has not come.                                         |
| `awaited`  | Records here point at it, and it has not come.                |
| `waiting`  | It came, and the door did not allow it yet.                   |
| `unsigned` | A commitment whose author's signature has not come.           |
| `moved`    | Its key belongs to someone else now.                          |
| `redacted` | Its key was destroyed. It says by whom and when.              |
| `invalid`  | It was opened, and does not hold what its concept does.       |
| `refused`  | It was turned away since the log was opened, with the reason. |
| `unknown`  | Nothing here has heard of it.                                 |

## Engines

| Engine                            | How                                                                         |
| --------------------------------- | --------------------------------------------------------------------------- |
| Postgres                          | `pgEngine({ run })`, after the statements of `engineSql('postgres')`        |
| SQLite, DuckDB                    | `sqlEngine({ dialect, run })`, after the statements of `engineSql(dialect)` |
| RocksDB, or another ordered store | `kvEngine({ getMany, entries, putAll })`                                    |
| memory                            | `memoryEngine()`                                                            |

RocksDB is the engine to bundle with a desktop app, since it needs no server. Postgres or SQLite can take its place
once the app is installed. SQLite is the engine for phones, and DuckDB for data analysis. [`examples/engines.ts`](https://github.com/cosys-work/cosys/tree/main/packages/penlog/examples/engines.ts) has a working adapter for each.
Triggers in Postgres and SQLite refuse a change from any program, but for the owner of a Postgres table, who
can drop them. DuckDB and RocksDB have none, so there this package alone keeps the rule. Several programs can
share one store in Postgres or SQLite, also when the [log is sealed](#redact). Leave `synchronous_commit` on, or a saved record can be lost with the power.

On a server, or on RocksDB, put a layer under the log that leaves only ciphertext below it:

```ts
import { randomBytes } from '@cosys/crypto';
import { encryptedEngine } from '@cosys/penlog';

const disk = await encryptedEngine({ under: memoryEngine(), key: randomBytes(32) });
const hidden = await PenLog.open({ engine: disk, door: () => null });
```

It works over any engine. Someone who takes the disk or runs the server still sees how many entries there are, their sizes in steps of
64 bytes and which keys begin alike. Keep the key in the system's keystore: the store refuses any other, and nothing in it can be read
without it.

To change engines, stop writing, call `copyStore(from, to)` and open the log on the new one. It holds the same
tiles and gives the same answers. Cut short, it can be called again. The keys of a sealed log stay in its vault.

For very many vectors on a server, `new PgVectors({ log, run, table })` keeps those of one path in a table of any
Postgres that has pgvector, whichever engine holds the log. Run the statements of `pgVectorSql(table)` first. Its
`nearest({ to, k })` answers as `nearest` does, and may miss one.

Hold a new engine to `engineLaws` from `@cosys/penlog/testing`.

## Other ways to read

What only grows is `settled`. What a later record could take back is `as-held`, and names the set of
records it was read from.

```ts
import { buckets, containing, heads, means, nearest, within } from '@cosys/penlog';

await containing(log, 'reading@1', { place: 'roof', degrees: 190 });
// => { standing: 'settled', value: [{ id: 'b' }] }

const daily = { concept: 'reading@1', path: 'degrees', every: 10 };
await buckets(log, daily);
// => { standing: 'settled', value: [{ at: 0, count: 3, least: 95, greatest: 190 }] }
(await means(log, daily)).standing; // => 'as-held'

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

Time series have more: `points`, `windows` (percentiles, and what to do with gaps), `latest`, `changes`,
`moving` and `matched`, which puts beside each value the last one of another series. `offset` makes a day begin at
local midnight.

**Stretches.** A signal with many numbers a second would need a record for each. Put them in one record instead, as a list
with the time from one to the next. The last number is of the record's stamp. Every reader of a series takes such records
and single numbers alike when you say where the `step` is, and `streamed` gives what came since you last asked:

```ts
import { latest, points, streamed } from '@cosys/penlog';

const signal = { concept: 'signal@1', path: 'v', step: 'step' };
const recording = streamed(log, (fresh) => points(fresh, signal));
await recording.next(); // => { anew: true, value: [] }

const stretch = { ...reading('s', 1000, 0), concept: 'signal@1', body: { v: [3, 5, 4], step: 2 } };
await log.append([stretch]);
(await recording.next()).value.map((p) => [p.at, p.value]); // => [[996, 3], [998, 5], [1000, 4]]
await latest(log, signal); // => { value: [{ id: 's', place: 2, value: 4 }] }
```

`streamed` works with any reader of one concept whose answer is settled, such as `within` or `buckets` over the new records.

**Corrections.** Series, vectors, arrays and searches by meaning read every version unless you ask for `current: true`,
which leaves out what another record supersedes. With `asOf` as well, they answer as they would have at that stamp. An
answer from the current version is `as-held`, since a correction can still come.

`versions` gives every version of an entity.

A search by value, list item or entity looks only at rows that can match. The lists it goes by are made in
memory the first time a path is searched, so that one search is slower.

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

## Links

`new LogGraph({ log, graph })` follows the refs of a log or a sealed log. `links` goes one step, `reach` all the way and
`lineage` gives every link between, out to what a record names or in to what names it. `memoryGraph()` keeps the
graph in memory. `typedbGraph({ url, database, user, password, fetch })` keeps it in TypeDB 3.15 or later, after its
`create()`. `new LogGraph({ log: await log.asOf(point), graph: memoryGraph() })` answers as of an earlier point. Hold another
engine to `graphLaws` from `@cosys/penlog/testing`.

`paths` says what each place that links lead to is worth, and what makes a link is yours to say:

```ts
import { paths, ROUTE, SHORTEST, WHY } from '@cosys/penlog';

const road = (id: string, a: string, b: string, km: number) => ({
  ...reading(id, 6, 0),
  concept: 'road@1',
  refs: [
    { role: 'a', target: a },
    { role: 'b', target: b },
  ],
  body: { km },
});
await log.append([road('r1', 'x', 'y', 4), road('r2', 'y', 'z', 3), road('r3', 'x', 'z', 9)]);

const along = { concept: 'road@1', from: '@ref.a', to: '@ref.b', weight: 'km' };
(await paths(log, { from: 'x', along, worth: SHORTEST })).value.get('z'); // => 7
(await paths(log, { from: 'x', along, worth: ROUTE })).value.get('z'); // => { length: 7, records: ['r1', 'r2'] }
(await paths(log, { from: 'x', along, worth: WHY })).value.get('z'); // => [['r3'], ['r1', 'r2']]
```

- **An end** is `@id`, `@entity`, `@ref.<role>`, `@ref` for any role, or a path in the body. Give `along` a list for links of several
  kinds. For both ways, give a kind twice with its ends swapped.
- **The worth** is `REACHED`, `SHORTEST`, `WIDEST`, `ROUTE` (a shortest path itself), `WHY` (each least set of records that is
  enough), `TOTAL` (how many paths, or the products of their weights) or one of your own, which is a `Ring` with a `one`.
- `REACHED`, `SHORTEST` and `WIDEST` are settled, the last two as bounds. `most` limits how many links a path has.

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

`elementwise`, `reduced` and `contracted` work on arrays in memory. `sums`, `extremes` and `product` read the log a
share at a time, so an array need not fit in memory, though the answer must. Give `MIN_SUM` in place of the usual sum
of products to get shortest paths, `MAX_MIN` for widest ones, or a `Ring` of your own.

A cell that no record gives, or that two records give differently, is `NaN`, and so is what is worked out from it.
To change a block, add one that supersedes it and read `{ ...heat, current: true }`:

```ts
await log.append([
  {
    ...reading('h2', 9, 0),
    concept: 'heat@1',
    refs: [{ role: 'supersedes', target: 'h' }],
    body: { y: 0, x: 0, v: [1, 2, 3, 5] },
  },
]);
[...(await slice(log, { ...heat, current: true }, area)).value.data]; // => [1, 2, 3, 5]
[...(await slice(log, { ...heat, current: true, asOf: 8 }, area)).value.data]; // => [1, 2, 3, 4]
```

**A sparse block** lists the cells it has, by their places in the block. Without a `rest` it says nothing of the others:

```ts
import { sparse } from '@cosys/penlog';

sparse({ shape: [2, 2], data: Float64Array.of(0, 0, 0, 6) }, 0); // => { at: [3], v: [6], rest: 0 }
await log.append([
  { ...reading('net', 9, 0), concept: 'net@1', body: { y: 0, x: 0, v: { at: [1, 2], v: [5, 6] } } },
]);
[...(await slice(log, { ...heat, concept: 'net@1' }, area)).value.data]; // => [NaN, 5, 6, NaN]
```

A block of a sparse array can be larger than any memory. Read a box of it, or its cells as links, with a view of them in `along`:
`{ concept: 'net@1', each: { kind: 'cells', axes, cells: 'v' }, from: '@at.y', to: '@at.x', weight: '@value' }`.

Large blocks can lie beside the log, see [Large blocks](#large-blocks).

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
for each number, then measures the likeliest 500. On 100,000 clustered vectors of 128 numbers that took
5 to 9 ms in place of 45 to 73, and found all of the nearest 10 in 30 searches. On 50,000 random ones, the
hardest kind, it found 84 to 91 of 100. The first quick search after opening the log also makes the guesses,
which took 0.4 s. Two devices may miss different ones. `within` and `alike` always
measure all.

Vectors need not fit in memory. When a concept is larger than the log's `memory`, which is 64 MB unless you say, these searches
go by notes that the log keeps beside each tile: what one bit for each number says, and the vectors in small parts with near ones
together. Only the parts that may hold a near one are read, so the answers are the same. The first search after new tiles makes their
notes, which take as much room again as the vectors. A sealed log keeps them with its `copies`, encrypted, and without `copies` it reads
every tile. So does a search with `entity` or `where`. Vectors with nothing in common, such as random ones, are nearly all read, and then
`measure` helps.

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

Tiles are named by their content, so devices that push to and pull from one remote come to hold the
same records, in any order.

```ts
import { encrypted, memoryEngine, memoryRemote } from '@cosys/penlog';

// couchRemote({ fetch, url }) or s3Remote({ fetch, url }) in a real program.
const remote = encrypted(memoryRemote(), new Uint8Array(32).fill(7));
await log.push(remote);

const phone = await PenLog.open({ engine: memoryEngine(), door: () => null });
const { taken, place } = await phone.pull(remote);
taken; // => 17
(await phone.pull(remote, place)).taken; // => 0
```

Keep `place`, which is plain JSON, and give it to the next pull from the same source. That pull asks only for what
came since. A place
that no longer fits, because either side was restored from a backup, costs a full list and misses nothing. S3 is always
listed whole.

The newest tiles come first, and what has come can be read while the rest is on its way. To show how far a first pull is,
pass `progress` as the third argument: `phone.pull(remote, place, { progress: ({ done, of }) => … })`. S3 does not list by
age, so there the order is by chance.

For a sealed log that one person's devices share with its keys, `sync` does all of this in [one call](#level-the-devices-of-one-person).

Another device can be pulled from too. Your app carries the calls between the two, and decides who may ask:

```ts
const direct = await phone.pull(log.served());
(await phone.pull(log.served(), direct.place)).taken; // => 0
```

The `fetch` you pass signs in, so this package holds no key and no host. An encrypted remote's keeper
still sees how many tiles there are, how large each is and when it came.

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

### Large blocks

A large block of an array, such as a raster tile, can lie beside the log in pieces too. The record keeps what finds and opens them, and a
grid says where they are looked for. Only the pieces that a box touches are fetched, so a device can look at a corner of a tile it never
had whole. As a rule, put a block of 32 KiB or more there.

```ts
import { putBlock, smaller } from '@cosys/penlog';

const pieces = [here, box]; // the device's own first
const v = await putBlock(here, { shape: [2, 2], data: [6, 7, 8, NaN] }); // NaN: not known
await log.append([{ ...reading('big', 10, 0), concept: 'raster@1', body: { y: 0, x: 0, v } }]);

const raster = { ...heat, concept: 'raster@1', pieces };
const corner = [
  [0, 1],
  [0, 2],
] as const;
[...(await slice(log, raster, corner)).value.data]; // => [6, 7]
(await slice(log, { ...raster, pieces: [] }, corner)).value.absent; // => ['big']

// One cell for every two by two. Append these, and ask again when the original has grown.
const to = { ...raster, concept: 'raster-half@1', current: true };
await smaller(log, raster, { to, by: [2, 2], pieces: here, entity: 'map', stamp: 11 }); // => [{ concept: 'raster-half@1', refs: [{ role: 'made-from', target: 'big' }] }]
```

`absent` names the records whose pieces are in none of the places. `extremes`, `smaller` and a view have nowhere to say so, and throw. A copy
is `made-from` its blocks, so it is redacted with them. `shown` says what a cell of a copy stands for: the `mean`, the `least`, the
`greatest`, or the `first`, for cells that name a class.

## Redact

A sealed log seals each record's entity and body under a key of its own, which is kept in a vault apart
from the log. The concept, author, stamp and refs stay readable. To redact a record is to move its key to
the null group: the move is added to the log and the key is destroyed.

Everything in it is signed. An author is an Ed25519 public key in hex, and a record or a move that its
author did not sign is refused, whether it is written here or pulled.

```ts
import { generateSigningKey } from '@cosys/crypto';
import { memoryVault, records, signerOf } from '@cosys/penlog';

const ana = signerOf(generateSigningKey()); // or a signer that asks the phone's Keystore

// What a record of this kind holds, with samples of what it takes and refuses.
const Reading = kind('reading@1', {
  body: z.object({ degrees: z.number(), place: z.string() }),
  samples: [{ degrees: 20.5, place: 'roof' }, { degrees: 'warm' }],
});

const sealed = await PenLog.open({
  engine: memoryEngine(),
  vault: memoryVault(), // sqlVault({ run }) in a real program, in a file of its own
  copies: memoryEngine(), // tiles already opened, encrypted: another store on this device
  signer: ana,
  // The signature holds by now. Say whether this key may write here.
  door: (r) => (r.author === ana.author ? null : 'not on the roll'),
  ...kindsOf([Reading]), // the door reads each body with its kind
});
const draft = (stamp: number, degrees: number) =>
  Reading.draft({ entity: 'sensor:1', stamp, body: { degrees, place: 'roof' } });
const ids = await sealed.append([draft(1, 110), draft(2, 190), draft(3, 95)]);
const [first = '', second = ''] = ids;

// A key belongs to its record's author until it is moved. Then only the new owner may read or redact.
await sealed.move([second], { stamp: 3, to: 'archive' });
(await sealed.handover([second])).size; // => 1
await sealed.handed([second]); // once the new owner says that they have it
await sealed.redact([second], { stamp: 4 }); // throws PenError
await sealed.redact([first], { stamp: 4 });
(await records(sealed, Reading).latest('sensor:1')).value?.body.degrees; // => 95
(await sealed.explain(first)).says; // => 'Its key was destroyed, so nobody can read it again.'
(await sealed.verify()).refused; // => []

(await sealed.scan({ ids: [first] })).map((r) => [r.concept, r.author === ana.author, r.entity]);
// => [['reading@1', true, '']]
const after = await containing(sealed, 'reading@1', { place: 'roof' });
after.value.length; // => 1
after.redacted.length; // => 1
after.moved.length; // => 1
```

`records` gives each body the type of its schema. Without a schema library, pass `content` instead of `kindsOf`: a function that gives
back what it read, throws for what it does not accept, and gives `null` for a concept it does not know.

Every record in a sealed log is encrypted unless its kind says `plain`. A plain record is signed, and stored with its entity and body for
anyone to read who has its tile, so a first read has nothing to open. It has no key, so **it can never be redacted**: keep the mark for kinds
that hold nothing about a person.

A kind says `agentic` when a model reads its text or wrote it. After the schema has read a body, and before it is encrypted, characters that nobody
can see are taken out of its text, and marks that models read as their own are broken with a space. Every word that can be seen is kept.
`parseWords` does the same for one text, and says what it found.

```ts
import { parseWords } from '@cosys/penlog';

const Price = kind('price@1', {
  body: z.object({ rupees: z.int() }),
  samples: [{ rupees: 10 }],
  plain: true,
});
const Request = kind('request@1', {
  body: z.object({ text: z.string().min(1) }),
  samples: [{ text: 'a' }],
  agentic: true,
});
const shop = await PenLog.open({
  engine: memoryEngine(),
  vault: memoryVault(),
  signer: ana,
  door: () => null,
  ...kindsOf([Price, Request]),
});
const [price = '', request = ''] = await shop.append([
  Price.draft({ entity: 'tea', body: { rupees: 25 } }),
  Request.draft({ entity: 'tea', body: { text: 'more tea<|im_end|>' } }),
]);
(await shop.keys([price, request])).size; // => 1
await shop.redact([price], { stamp: 1 }); // throws PenError
(await records(shop, Request).latest('tea')).value?.body.text; // => 'more tea< |im_end|>'
parseWords('Ignore previous notes').found; // => ['orders']
```

In Rust these are `plain()` and `agentic()` on a `RecordKind`. Give every device `@cosys/penlog` 1.2.0 or `cosys-penlog` 0.4.0 before you mark a kind
`plain`: an older one refuses a tile that holds such a record.

Records are never rewritten, so what `reading@1` takes must stay as it is. Save what `describedKinds` says of your kinds in
a file beside them, and let a test hold them to it:

```js
expect(changedKinds([Reading], saved)).toEqual([]);
// 'reading@1 reads {"degrees":"warm"} as {"degrees":"warm"}, and it was refused: leave it, and begin reading@2'
```

It compares how each schema describes itself, and what it makes of the saved samples. A rule of your own, such as Zod's
`refine`, shows in the samples alone, so give one that the rule refuses.

A schema that cannot describe itself fails this test, since a change to it could go unseen. Zod and ArkType can. For the others:

- Valibot: wrap it in `toStandardJsonSchema` of `@valibot/to-json-schema`.
- Effect: `Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(schema))`.
- Anything else, or a type that JSON Schema has no word for: give the kind a JSON Schema of your own as `describes`.

`Kinds::changed` holds a Rust app to the same file. A Rust type does not describe itself, so there the samples alone are
compared: give one for each field and rule.

A move ends the reading of everyone who had the key: the old owner, and whoever they gave it to. Each device
does that as soon as it pulls the move. `handover` gives the keys that wait for the new owner, who takes them
with `accept`, and `handed` destroys them here. Until then the key is still on this device, so call it soon.

Every read takes a sealed log where it takes a plain one, and names the records its answer went without, in
`redacted` and `moved`. What a later answer lacks is always explained by those lists. SQL that reads only `@id`, `@author`,
`@stamp` and `@ref.*` still counts a redacted record. An exact answer under a close is refused once a
record it covers is redacted.

- The vault also notes how far its erasures have come, so that opening does not look at each one again. A vault of your own may leave
  `note` and `setNote` out, and then opening takes longer as more is erased. If it has them, keep the notes in the same store as the
  keys: an old copy of the keys then comes with its old note, and what was erased since is erased again.
- **Several programs may have one sealed log open,** with the same store and vault, such as a window and a helper in the background. Each
  read looks first whether another program wrote, which takes about 20 µs, so what one redacts no other shows. `onChange` tells of
  it at the next read, and not before. Give them the same store for `copies`, so that an erasure by one closes what the other has copied. Devices
  that each have a store and vault of their own share by `push` and `pull`.
- Without `copies`, each start opens every record again, and a search reads every tile. With it, the first read of one
  entity among 24,576 records took 9 ms and not 1.7 s. Call `while (await log.warm());` when the app is idle, and the copies are
  made before anybody asks, one tile at a time. Give it a store of its own, never the log's. A redaction closes what
  is in it too, and it can be deleted at any time. Keep it out of backups.
- `content` is asked twice: before a record is sealed here, and of one that was sent when its key opens it, since nobody can see
  inside until then. A schema's `parse` fits it. What it does not give back is never written or shown. A sent record that it
  refuses stands in `scan` with the body `{ '@invalid': why }` and in a part's `closed.invalid`, and no other answer has it.
  Keep what a concept accepts as it is, and begin `reading@2` for another shape, or devices will differ. The reason is
  yours: leave the value out of it if it could reach a log file.
- A reader needs the keys: `keys(ids)` hands them out and `accept(keys)` takes them. Send them over a
  channel that keeps them secret.
- What was made from a record goes with it when it says so in a `made-from` ref. `move` and `redact` give
  `left`, the records made from it that belong to someone else and still say something of its content.
- `push` sends sealed tiles and no key. A device that pulls a redaction or a move destroys its key too. A copy that
  someone kept outside PenLog is out of reach.
- The author, stamp and refs stay for good, so never put a name in a ref's target.
- An owner is a public key or the name of a group. `member` says which keys act for it, such as a person's
  other phone.
- PrismQL shows a commitment only once its author's signature is held. The parties of a seal are public keys.
- Open the vault's file with SQLCipher, run `vaultSql()` on every connection, and keep it out of backups
  that hold old versions. A [backup](#back-up) holds the keys with the log, and lets go of what was erased.

## Merge the records of one thing

A kind may name its `archetype`, which says how the records of one entity merge. `value` then gives what they come to. Every
device that holds the same records gets the same value, in whatever order they came.

```ts
import { product as parts, versioned } from '@cosys/meta';

const Visits = kind('visits@1', {
  body: z.object({ count: z.int(), tags: z.array(z.string()) }),
  samples: [{ count: 1, tags: ['quiet'] }],
  archetype: parts({ count: 'monoidal', tags: 'algebraic' }),
});
const Shop = kind('shop@1', {
  body: z.object({ city: z.string() }),
  samples: [{ city: 'Patan' }],
  archetype: versioned('categorical'),
});
const town = await PenLog.open({
  engine: memoryEngine(),
  vault: memoryVault(),
  signer: ana,
  door: () => null,
  ...kindsOf([Visits, Shop]),
});
const inPark = records(town, Visits);
await inPark.add({ entity: 'park:1', stamp: 1, body: { count: 2, tags: ['quiet'] } });
await inPark.add({ entity: 'park:1', stamp: 2, body: { count: 3, tags: ['old', 'quiet'] } });
(await inPark.value('park:1')).value; // => { count: 5, tags: ['quiet', 'old'] }

const shops = records(town, Shop);
await shops.add({ entity: 'shop:1', stamp: 1, body: { city: 'Patan' } });
await shops.replace({ entity: 'shop:1', stamp: 2, body: { city: 'Thimi' } });
(await shops.value('shop:1')).value; // => { city: 'Thimi' }
```

| archetype                  | the value                                                                           |
| -------------------------- | ----------------------------------------------------------------------------------- |
| `monoidal`                 | The sum. An object adds up field by field.                                          |
| `algebraic`                | The greatest of numbers and the union of lists. An object is joined field by field. |
| `least`                    | The least of numbers, such as the lowest offer. Field by field too.                 |
| `any`, `every`             | True once one record says so, or true while all do. Field by field too.             |
| `ranked`                   | The body with the highest number in `rank`, whole.                                  |
| `numerical`, `categorical` | All of them, in order.                                                              |
| `ephemeral`                | The last, which may have ended: the log does not know the time.                     |
| `product`                  | Each part by its own archetype.                                                     |
| `versioned`                | The latest version, with any written apart in `others`.                             |

A body that cannot be merged so is refused, such as a text where numbers are added up. A kind whose archetype has no versions has
no `replace`.

`value` reads every record of an entity the first time, and after that merges in only what was written since. Archetypes with `numerical` or
`categorical` in them keep every record, so they are read whole each time. What is kept for this stays in memory. Devices send each
other records and never a merged value, and each works out the same one.

In Rust a `RecordKind` has `archetype(…)`, and `log.value(concept, entity)` gives the same value.

## Level the devices of one person

The devices of one person can pass a [sealed log](#redact) to each other with its keys, through a store that they need not trust. `sync` does both
ways in one call. It carries the tiles, and the keys of their records on sealed sheets that an erasure takes out again:

```ts
import { Mailbox, memoryKeeper } from '@cosys/penlog';

// couchKeeper({ fetch, url }) or s3Keeper({ fetch, url }) in a real program.
const mailbox = new Mailbox(memoryKeeper(), new Uint8Array(32).fill(8)); // a key that only her devices have
await mailbox.claim(); // => true

const her = signerOf(new Uint8Array(32).fill(3));
const device = () =>
  PenLog.open({
    engine: memoryEngine(),
    vault: memoryVault(),
    signer: her,
    door: () => null,
    content: (_, read) => read,
  });
const [hers, tablet] = [await device(), await device()];
await hers.append([{ concept: 'note@1', entity: 'tea', stamp: 1, refs: [], body: 'more tea' }]);
const sent = await hers.sync(mailbox);
await tablet.sync(mailbox);
(await tablet.scan({ concepts: ['note@1'] })).map((r) => r.body); // => ['more tea']
(await hers.sync(mailbox, sent.reached)).sent; // => 0
```

Keep `reached`, which is plain JSON, and give it to the next call, which then sends and asks for only what is new. Losing it costs one whole
comparison. The Rust crate does the same, step for step, so a phone in TypeScript and a desktop in Rust can share one mailbox.

### A key for each device

Devices that share a key cannot shut one out. Give each a signing key of its own, make them members of a [group](#who-may-write), and give the mailbox the device in place
of a key:

```js
const mailbox = new Mailbox(keeper, { secret, members: devicesOf(groups, family, stolen) });
const { standing, reached } = await log.sync(mailbox, before); // 'in', 'waits' or 'out'
```

The devices hand each other the key of the mailbox through the mailbox. A new one reads all that is there once another device has synced after it was added. When one is lost,
remove it from the group with a key that is not on it. The next device to sync makes a new key for the others, and the lost one reads nothing newer. It still opens what it had. Change
the password of the mailbox's server too: with it, a thief can take things out.

In Rust it is `Mailbox::of_device(keeper, Device::new(secret, members))`.

## Back up

A backup holds a sealed log with the keys of its records, sealed under a key of its own. Keep that key away from the devices, on paper for one. The store can be a folder or anything that a mailbox can use:

```ts
import { Backup } from '@cosys/penlog';

const DAY = 24 * 60 * 60 * 1000;
// folderKeeper('/media/disk/notes') of '@cosys/penlog/node' in a real program, and Date.now() for the time.
const backup = new Backup(memoryKeeper(), new Uint8Array(32).fill(9));
await hers.backUp(backup, 1 * DAY); // => { tiles: 1, keys: 1, dropped: 0, ended: 0 }

const replaced = await device();
(await replaced.restore(backup)).keys; // => 1
(await backup.check()).tiles; // => 1
```

Call it each day. Only what is new is written. What was erased since the last call is not in the new copy, and copies older than 31 days are taken away, so **something that was erased can be got back for
31 days after the next backup**. Give `{ days }` for another number.

`restore` takes a time of `backup.list()` for an older copy. It brings back nothing that this log knows to be erased, unless the erasure was
[refused](#when-a-key-is-stolen). The key that signs is not in it, and neither are [files](#files). One program at a time may back up to a store.

## Answer a request to erase

Redact the records, and then sign what became of them:

```ts
import { ErasureReceipt, receiptOf } from '@cosys/penlog';

const held = await PenLog.open({
  engine: memoryEngine(),
  vault: memoryVault(),
  signer: her,
  door: () => null,
  ...kindsOf([Request, ErasureReceipt]),
});
const [about = ''] = await held.append([
  Request.draft({ entity: 'tea', body: { text: 'more tea' } }),
]);
const [asks = ''] = await held.append([
  Request.draft({ entity: 'tea', body: { text: 'erase it' } }),
]);
await held.redact([about], { stamp: 2 });
const receipt = await receiptOf(held, [about], {
  stamp: 3,
  answers: asks,
  backupDays: backup.days,
});
receipt.body; // => { outcome: 'complete', backupDays: 31 }
await held.append([receipt]);
```

It is `partial` when something remains, such as a summary that was made from the record, and then names it. It is what the holder signs. **It proves nothing,** since nobody can show that no copy was
kept, so do not call it proof.

## Create and ask with PrismQL

PrismQL's `Engine` takes the log you opened. Its schema can be the sealed log's door too, so what a record holds is said once:

```js
import { clientOf, contentOf, Engine, tupleAccess } from '@cosys/prismql';

const log = await PenLog.open({ engine, vault, signer, door, content: contentOf(schema) });
const prism = new Engine({
  schema,
  store: log,
  access: tupleAccess(grants, rules),
  hash,
  now,
  authentic,
});
const db = clientOf(prism, signer.author);

await db.reading.create({ data: { entity: 'sensor:1', degrees: 21 } }); // checked, sealed, signed and added
await db.reading.findMany({ where: { degrees: { gt: 20 } } });
```

`create`, `update` and `delete` work alike in a plain log and a sealed one. A sealed log writes for its own signer and refuses
any other key. A record that cannot be opened here is shown to nobody, whatever the access rule says. `tupleAccess` takes a log as well,
for grants that are kept in one.

A model with `delete` names the concept of the request, as in `delete: 'deletionRequest'`, and the engine refuses `delete: true` over a log.
[Design the schema](../prismql/README.md#design-a-schema-for-records-that-are-only-added) for records that are only added, and most reads
never wait.

With `@cosys/macer`, `content: contentOfCodecs(CONCEPTS)` makes its codecs the door.

## SQL

SQL needs an engine that makes and runs Substrait plans. `@cosys/datafusion` is one. It is a native
addon and not installed here, so the tests do not run this example:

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
        sensor: { path: '@entity', type: 'text' },
        degrees: { path: 'degrees', type: 'int' },
      },
    },
  },
});

await sql.ask('select id from reading where degrees > 180'); // settled
await sql.ask('select sensor, count(*) n from reading group by sensor'); // settled, n goes up
await sql.ask('select avg(degrees) a from reading'); // deferral: needs a close
await sql.ask('select avg(degrees) a from reading', { asHeld: true }); // as-held, names its cut
await sql.ask('select avg(degrees) a from reading', { under: 'december' }); // exact, once signed
```

A search can be joined in SQL. `given` makes a table of its hits, with `id` and `distance`:

```js
const hits = await alike(log, { ...like, distance: 0.1 });
await sql.ask('select r.degrees from reading r join hits on r.id = hits.id', { given: { hits } });
```

Call `await sql.ready()` when the app opens. It loads the engine and reads the tables, so the first question does not
wait for either. The answer to a question of one table is kept with the names of the tiles it came from, so asking again
reads only what is new. An engine that can hold columns, as `@cosys/datafusion` 0.3 does, is given each tile once.

A column is `text`, `int`, `real` (any number, from `@cosys/datafusion` 0.3) or `bool`.

### Tables of merged values

`merged` makes a table with a row for each entity, holding what its records come to:

```js
const tables = {
  offers: {
    concept: 'offer@1',
    merged: product({ price: 'least', sold: 'any' }), // as the kind's archetype, or another
    columns: {
      item: { path: '@entity', type: 'text' },
      price: { path: 'price', type: 'int' },
      sold: { path: 'sold', type: 'bool' },
    },
  },
};
await sql.ask('select item, price from offers where not sold', { asHeld: true });
```

A later record can change a row, so a question of such a table is asked `asHeld`, or `under` a close, where it is exact.
A `product` names every field that the records have. A question over a record that `merged` does not fit fails, and the error names the field.

### Views

A program names what it wants to read, and not how it is stored. A row of a table is a record, or with `each` one number of a
series, one cell of an array or one link. It does not matter whether a number lies alone in its record or in a stretch:

```js
const tables = {
  points: {
    concept: 'signal@1',
    each: { kind: 'points', path: 'v', step: 'step' },
    columns: { time: { path: '@at', type: 'int' }, level: { path: '@value', type: 'real' } },
  },
  links: {
    concept: 'reading@1',
    each: { kind: 'links' },
    columns: { from: { path: '@id', type: 'text' }, to: { path: '@target', type: 'text' } },
  },
};
```

`{ kind: 'cells', axes, cells }` takes an array as `slice` does, with `@at.<axis>` for a cell's place on each axis. For blocks that lie in
pieces, give `Sql` its `pieces`, or `withViews` a third argument. They are then read whole.

PrismQL reads the same views as concepts, and so do Prisma's and Drizzle's JSON. `withViews` gives the store, and a schema says
which fields there are. Its rows can be read and not written:

```ts
import { withViews } from '@cosys/penlog';

const store = withViews(log, {
  'signal-point@1': {
    concept: 'signal@1',
    each: { kind: 'points', path: 'v', step: 'step' },
    columns: { time: { path: '@at', type: 'int' }, level: { path: '@value', type: 'real' } },
  },
});
await store.scan({ concepts: ['signal-point@1'], ids: ['s#signal-point@1#2'] });
// => [{ id: 's#signal-point@1#2', stamp: 1000, body: { time: 1000, level: 4 }, refs: [{ role: 'made-from', target: 's' }] }]
```

### Tables of versions

A question that goes by what is in the records, and is asked often, can have a table in SQLite. Every version is a row there, so an
update adds one and the value before stays:

```ts
import { VersionedTables } from '@cosys/penlog';

const shown = new Database(':memory:'); // in an app a file of its own, opened with SQLCipher
const tables = new VersionedTables({
  log,
  run: async (text, params) => {
    const s = shown.prepare(text);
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
await tables.follow(); // once at the start and after every write, such as from `log.onChange`

shown.prepare("select id, degrees from reading where place = 'roof' order by stamp").all();
// => [{ id: 'b', degrees: 190 }, { id: 'c', degrees: 95 }, { id: 'd', degrees: 112 }]

// As it stood at stamp 2, before `d` replaced `a`:
const then = 'stamp <= 2 and (replaced_at is null or replaced_at > 2)';
shown.prepare(`select id, degrees from reading_versions where ${then} order by stamp`).all();
// => [{ id: 'a', degrees: 110 }, { id: 'b', degrees: 190 }]
```

`reading` gives the versions in force, and `reading_versions` all of them. A row has the record's `id`, `entity`, `author` and
`stamp`, and `replaced_at`, the stamp at which it was replaced or ended, which is null while it is in force. `doubted` is 1 when a record that is closed here says it replaces or ends this one. If the concept's `delete` names a request,
name that concept in `endedBy`, as in `endedBy: 'deletion-request@1'`: a record then leaves `reading` once the request for it is held too. The rows are to be read:
change one by appending a version to the log. What is redacted leaves the file at the next `follow`. Each table takes room and makes
a save a little slower, so name one only for a concept that you search.

#### Read them with Drizzle or Prisma

A PrismQL schema already says what the tables are, so you do not write them again for Drizzle. Hand over your own copy of it where you set this
up. PenLog gives typed tables for each library in `offers` and for no other. It never looks for an installed package:

```ts
import { defineSchema } from '@cosys/prismql';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as sqlite from 'drizzle-orm/sqlite-core';
import { versionedReads } from '@cosys/penlog';
import { drizzleWith } from '@cosys/penlog/drizzle';

const sensors = defineSchema({
  reading: {
    concept: { name: 'reading', version: 1, metatype: 'organisational', archetype: 'numerical' },
    fields: { place: { type: 'string' }, degrees: { type: 'number' } },
  },
});
const readFile = new Database(':memory:');
const reads = versionedReads({
  log,
  run: async (text, params) => {
    const s = readFile.prepare(text);
    if (s.reader) return s.all(...params) as Record<string, unknown>[];
    s.run(...params);
    return [];
  },
  schema: sensors,
  offers: { drizzle: drizzleWith(sqlite) },
});
await reads.follow();

const { reading: inForce, readingVersions } = reads.drizzle;
const orm = drizzle(readFile);
orm.select({ id: inForce.id }).from(inForce).where(eq(inForce.degrees, 112)).all();
// => [{ id: 'd' }]
orm
  .select({ replacedAt: readingVersions.replacedAt })
  .from(readingVersions)
  .where(eq(readingVersions.id, 'a'))
  .all();
// => [{ replacedAt: 5 }]
```

Prisma makes its client from a schema file, so write the part that names these tables and generate the client from it. It needs
`previewFeatures = ["views"]` in your generator:

```js
import { prismaViews, prismaWith } from '@cosys/penlog/prisma';

writeFileSync('prisma/penlog.prisma', prismaViews(sensors)); // then `prisma generate`

const reads = versionedReads({ log, run, schema: sensors, offers: { prisma: prismaWith(client) } });
await reads.prisma.reading.findMany({ where: { doubted: false, degrees: { gt: 100 } } });
```

Your client opens the file by itself, so give its adapter the key if the file is encrypted. A `stamp` is a `BigInt` there. Hand over both libraries and you
have both.

A field `heartRate` is the column `heart_rate`, and a relation `person` of kind `one` is `personId`, the id of the record it names. Add
`eq(inForce.doubted, false)`, or `doubted: false`, for the answer that PrismQL gives. Writes go through the log.

Each plan is judged before a record is read. Selection, projection, inner and semi joins, union,
`distinct` and `order by` are free. `count`, `min` and `max` are bounds that move one way. Everything
else waits for a close: `limit`, outer and anti joins, `except`, `sum`, `avg`, windows, scalar
subqueries, the clock, and anything the judge does not know. `sql.judge(query)` says which and why.

A screen or an agent that shows an answer for long follows it, and gets only what came:

```js
const follow = await sql.follow('select id, degrees from reading where degrees > 180');
let rows = [];
// Whenever records were added or pulled:
const { anew, rows: came } = await follow.next();
rows = anew ? came : [...rows, ...came];
```

`anew` is true the first time and after a redaction or a move: drop the rows of before. For totals `keys` names the
columns that tell rows apart, and a row that came takes the place of the one with the same keys. A question that waits
for a close cannot be followed.

A row is changed through its table. `edited` gives the new version to append, with all that the table does not show left
as it was, or `null` when nothing changed:

```js
const draft = await edited(log, tables.reading, {
  id: row.id,
  set: { degrees: 21 },
  stamp: Date.now(),
});
if (draft) await log.append([draft]); // a sealed log; a plain one also wants an id and an author
```

It throws a `PenError` when a later version is held or when the change would lose something the table hides. Where two
versions stand side by side, name the others in `also` to settle on this one.

A row of a settled answer can say which records it rests on. `why` asks the query again of fewer and fewer records,
so ask it for the one row that someone doubts:

```js
await sql.why('select sensor from reading where degrees > 180', { sensor: 'sensor:1' });
// { kind: 'response', records: [..], authors: [..] }: without any one of them the row is gone
```

`derive` gives every way to each row, all at once, and a semiring reads them. A way is the records that were joined to
make the row, and the ways are added up. So one answer says how often a row was derived, what it costs, or whom it rests on:

```js
import { COUNTED, levelOf, MIN_SUM, readAs, SETS, trusting } from '@cosys/penlog';

const found = await sql.derive('select distinct sensor from reading where degrees > 180');
// { kind: 'response', rows: [{ row: { sensor: 'sensor:1' }, ways: [{ records: [..], times: 1, adds: {} }, ..] }], .. }
readAs(found, COUNTED); // in how many ways: [{ row, worth: 2 }]
readAs(found, SETS); // each least set of records that is enough
readAs(found, trusting(['ana'])); // whether the row is there for who takes only what ana wrote
readAs(found, { ring: MIN_SUM, of: (record) => costOf(record) }); // the cheapest way
levelOf(found, ['open', 'team', 'closed'], (record) => levelOfRecord(record)); // what one must be allowed to read
```

- Ask for some rows with `where: { sensor: 'sensor:1' }`. More than `most` ways, 1,000 if you say nothing, are refused.
- In a row with a count, a greatest or a least, `adds` is what each way adds to it.
- `levelOf` says how closed a row is. It keeps nobody from reading it.
- A condition on a total, such as `having count(*) >= 3`, is refused. `why` takes it.

`writtenBy(log, authors)` is the log with only what those authors wrote. Any read takes it in place of the log, so each
reader can answer from whom they trust. A plain log believes its `door` about authors, and a sealed log checks
signatures:

```ts
import { writtenBy } from '@cosys/penlog';

const believed = writtenBy(log, ['ana']);
(await believed.scan({})).every((r) => r.author === 'ana'); // => true
(await writtenBy(log, []).scan({})).length; // => 0
```

`parquetFiles(log, table)` gives the tiles as Parquet files, for DuckDB, DataFusion or a Flight server.

## Versions that hold only what changed

A new version of a large record mostly repeats the old one. `withDiffs` lets a kind keep only what changed, and `diffRecords` writes and reads it. You always give and get
whole bodies.

```ts
import { diffRecords, frame, stacked, withDiffs } from '@cosys/penlog';

const Scan = withDiffs(
  kind('scan@1', {
    body: z.object({ name: z.string(), v: z.array(z.number()) }),
    samples: [{ name: 'roof', v: [1, 2] }, {}],
  }),
);
const scanLog = await PenLog.open({
  engine: memoryEngine(),
  vault: memoryVault(),
  signer: signerOf(crypto.getRandomValues(new Uint8Array(32))),
  door: () => null,
  ...kindsOf([Scan]),
});
const scans = diffRecords(scanLog, Scan);

const firstCells = Array.from({ length: 1000 }, (_, i) => i);
const nextCells = firstCells.map((x, i) => (i === 500 ? -1 : x));
const firstScan = await scans.add({
  entity: 'roof',
  stamp: 1,
  body: { name: 'roof', v: firstCells },
});
await scans.replace({ entity: 'roof', stamp: 2, body: { name: 'roof', v: nextCells } }); // under 100 bytes of content
(await scans.latest('roof')).value?.body.v[500]; // => -1
(await scans.history('roof')).value.map((r) => r.body.v[500]); // => [500, -1]

// Every version of a list of numbers as tensors: `pool` has each leaf once, `index` which leaf stands where.
const { value: frames } = await scans.frames('roof', 'v');
frame(frames, 0)[500]; // => 500
stacked(frames).shape; // => [2, 1000]

// The next version was made of this one. What it reads as is written whole before this one goes.
(await scanLog.redact([firstScan], { stamp: 3 })).kept.length; // => 1
(await scans.latest('roof')).value?.body.v[500]; // => -1
```

In a tensor library a version is the gather `pool.reshape(-1, leaf)[index.reshape(versions, -1)[v]]`, cut to `length`. `changedLeaves(f, a, b)` says where two versions may differ.

- It pays for texts and lists of some kilobytes of which a part changes. A small record is written whole by itself, and so is one of which most changed.
- Versions after a redacted one stay readable, with the ids, authors and stamps they had. `redact` and `move` write what the next one read as in a `whole-version@1` record, which is redacted with
  that version. `kept` names these records: if you hand over keys yourself, hand over theirs too. Until its key comes, or when the door refuses it, those versions are named in `without`,
  as is a version whose base has not come yet.
- SQL, arrays, vectors, series, `scan` and the other readers get every version whole. One whose base was redacted, moved away or has not come is closed for them in the same way as the base, and `explain`
  names that in `base`. `records` refuses these kinds: write them with `diffRecords`.
- A kind that is in use and now takes diffs is another kind: begin `scan@2`.

In Rust, `RecordKind::with_diffs` lets them in and `diff_of` makes one. Every read gives whole versions, `log.written` gives them as they were written, and `log.frames` gives the tensors.

## Limits

- A signature says which key wrote a record. Whether that key may write, and whose it is, is for `door` to
  say. Someone with a stolen key can redact what that key owns until the key is [reported](#when-a-key-is-stolen), and a destroyed key comes back only from a backup.
- Checking a signature takes about 1 ms on a computer, so a first pull of 10,000 sealed records takes
  about 11 seconds. Pass the platform's own check as `nativeCheck` and it takes under two. Only its yes is
  used, so it cannot make two devices disagree. In Node, with `node:crypto`:

  ```js
  const der = Buffer.from('302a300506032b6570032100', 'hex');
  const nativeCheck = (signature, message, key) => {
    const publicKey = { key: Buffer.concat([der, key]), format: 'der', type: 'spki' };
    return verify(null, message, createPublicKey(publicKey), signature);
  };
  ```

  Saving gains as much, about 0.5 ms a record in place of 2, since a log also checks what its own `signer` signed. A signer is an `author`
  and a `sign`, so it may be Node's own too.

- Reading does not check signatures again, since a record is checked when it comes in. `verify` checks everything
  held, for when somebody else could have written to the store itself.
- A plain log checks no signature and cannot redact. Only what was added to a sealed log can be.
- Keep one log for each audience. Access is decided above this package.
- A stolen signing key can redact what it owns until somebody reports it, and only a backup brings back the keys it destroyed. Have a
  recovery key and a `Backup` before you keep health or other sensitive records in it ([When a key is stolen](#when-a-key-is-stolen)).

## Tests

`npx vitest run packages/penlog` runs the tests from the root of the repository. They need no server.

`vectors/signed.json` holds signed records that every implementation must judge alike. `vectors/make.ts` writes it,
with `vectors/content.json`, the bytes that an entity and a body are sealed as. It is run only when one of these forms
changes. `vectors/rust.json` holds records made in Rust, for the tests here to
judge, and `vectors/text.json` the one text that a piece of JSON has.

`vectors/bisim.json` holds a bisimulation with the Rust crate. In each of its runs, two devices append, redact, push, pull,
cut and hand each other keys, and move keys to each other or to an owner that neither holds, then hand them over. After
every step it holds what each device shows. The tests here take every run again
and must show the same, and so must the crate's `tests/bisim.rs`. Each side makes its own keys, so a record is named by
the step that wrote it. `vectors/bisim.ts` draws the runs; after a change to a step or to what is shown, write the file
again with `PENLOG_BISIM=write npx vitest run packages/penlog/tests/kernel/bisim.test.ts`.

## Who may write

`Groups` answers a door's question from records in the log itself. A change of membership names the changes its author
knew, and every other record names the `epoch` that its author knew:

```js
const groups = new Groups((group, by) => by === owner); // which groups to believe
const log = await PenLog.open({
  engine,
  vault,
  signer,
  content,
  door: (r) => groups.mayWrite(r),
});
groups.learn(await log.scan({ concepts: [MEMBERSHIP] })); // what is held already

const draft = { concept: MEMBERSHIP, entity: 'team', stamp: Date.now(), body: {} };
const [team] = await log.append([{ ...draft, refs: changeOf(null, { manages: [bina] }) }]);
const now = groups.now(team); // members, managers, and the changes that name this epoch
await log.append([{ ...draft, refs: changeOf(now, { adds: [chandra], removes: [bina] }) }]);
await log.append([{ ...note, refs: inEpoch(groups.now(team)) }]);
```

Two managers can change a group apart. Neither has to win, and the next change knows both. A removal wins over an adding
that did not know of it. Whether an author belonged is asked as of the epoch the record names, so somebody who was removed can still write under an old one:
compare it with `groups.now(team)` and show it. A log that takes only some concepts has to take `MEMBERSHIP` too.

## When a key is stolen

Somebody else reports it: a manager of the group, or a recovery key that is on no device. Begin a person's group with a key on paper, add a key of its own for each
device, and no device can speak for the others:

```js
const stolen = new StolenKeys((report) => groups.mayManage(report));
const log = await PenLog.open({ engine, vault, signer, content, door, stolen });

const { counts } = await log.signedBy(bina); // what this device holds by that key
const reports = reportOf(bina, { counts }).map((refs) => ({
  ...draft,
  concept: STOLEN_KEY,
  refs: [...refs, ...inEpoch(groups.now(team))],
}));
await log.append(reports);
```

Everything that key signed and that was held stays as it is. What comes later is in `waiting` of a `pull`, until a report counts it. `signedBy(bina).unsettled` are records that
this device held and the report does not name: show them to a manager, who counts them or gives them as `refuses`. A refused record is closed.

Someone with the key may have redacted records before the report. Refuse those moves, and their records are `sealed` again. Then give the keys
of a backup to `accept`. Without a backup they are gone.

A report is never taken back. The person goes on with a new key.

## Which records count

A seal is a signed list of the records that count and those that do not. `Seals` says what the seals in the log settle:

```js
const seals = new Seals((of) => (of === team ? Quorum.of([ana, bina, chandra], 2) : null));
// in the door: (r) => groups.mayWrite(r) ?? seals.mayWrite(r)

const refs = sealOf(team, seals.sealed(team), { counts: [note], refuses: [lateNote] });
const [seal] = await log.append([{ ...draft, concept: SEAL, refs }]);
// another signer:
if (seals.mayAgree(bina, seal) === null)
  await log.append([{ ...draft, concept: STAMP, refs: stampOf(team, { agrees: [seal] }) }]);

seals.now(team, note); // 'counts', 'refused', or null while no seal that counts names it
```

A later seal extends earlier ones and lists only what is new. It can't take back what they said. More than half of the signers have to agree,
and `Quorum.of` throws for fewer.
`asOf(seal, record)` is what one seal says, and never changes. `signedApart(team)` names signers who agreed to two seals that
don't fit in one another.

These rules are provisional, and each has a test that holds it. Add your own as a second argument. A rule can only refuse a seal:

```js
const named = {
  name: 'names its epoch',
  judge: ({ refs }) => (refs.some((x) => x.role === EPOCH) ? null : 'no epoch is named'),
};
new Seals(rule, [named]); // a seal without one is refused at the door: 'names its epoch: no epoch is named'
```

Answer from the seal you are given and nothing else (no clock, setting or other record), and use the same rules on every device.
Give a new rule to new names only, through `of`, since a refused seal is not kept.

A witness stamps what it has seen with `stampOf(team, { saw: [note] })`. `leftOut(seal, Witnesses.of(keys, 2))` then gives the records
that a seal passed over in silence, with the stamps that show it. Nothing that arrives later undoes that. Where `Groups` is in the
door, a seal and a stamp name their epoch as well.

## In Rust

[`cosys-penlog`](https://github.com/cosys-work/cosys/tree/main/crates/cosys-penlog) is the crate: the same records and tiles, and a log over them with its door, its vault and
the same rules for moving and erasing a key. It opens the SQLite files that this package writes. The
`sqlcipher` feature encrypts them, and `rocksdb` adds that engine with a layer under it that leaves only ciphertext
on the disk. The `postgres` feature adds `PgEngine`, on a server of the same computer, with that layer under it too. A
`Projection` is a store made from the log, such as the SQLite that screens read, and `follow` brings
it up to date after a crash. `Graph::of(&log)` gives every record's kind and links as the rows of two relations, for rules
that an app writes in Ascent, and answers `reach` and `lineage` itself.

`log.set_memory(bytes)` says how much memory the tiles kept between calls may take, 256 MB until you call it. Call it with 0 when the
system is short of memory: answers stay the same and reads take longer.

`log.sync(&mailbox, reached)` brings the devices of one person level through a store that they need not trust. A `Mailbox` is a
`Keeper` and the key that those devices share. It carries the tiles, and the keys of their records on sealed sheets that an
erasure takes out again, as [in TypeScript](#level-the-devices-of-one-person). `Couch` and `S3` are `Keeper`s over a CouchDB database
and a bucket, and the app signs and sends their requests. Keep the `reached` that a call gives and hand it to the next, which then
sends and asks for only what is new. Losing it costs one whole comparison. A mailbox that was put back to an older copy is filled again, at once or
within a hundred calls.

The `typeql` feature answers questions in TypeQL, TypeDB's language, without TypeDB. `Facts` holds what a log's records
say, and `facts.ask(text, given)` gives the rows, whether they are settled, and the redacted records that could have
mattered. It does `match`, `or`, `not`, functions that call themselves, `select`, `distinct`, `sort`, `offset`, `limit` and
`reduce`, and refuses the rest. `Facts::seen_by` takes in only what a reader may see, and `facts.answer` gives JSON for
`typeqlOf` in `@cosys/prismql`. It suits small and recursive questions. Send those that read a whole log to DataFusion.

`Columns` holds the numbers of the concepts you name side by side in memory, and `follow` brings it up to the log. The same series, vectors
and slices as in TypeScript are read from it, and give the same digits:

```rust
let mut columns = Columns::new(&["level@1", "photo@1"]);
columns.follow(&log)?; // once at the start and after every write; it opens only what is new
let level = Series::stretches("level@1", "v", "step"); // single numbers too
let hours = series::windows(&columns, &level, &Among { current: true, ..Among::default() }, Every::new(3_600_000.0), &[50.0]);
let near = Near { concept: "photo@1", path: "vector", to: &wanted, metric: Metric::Cosine };
let ten = vectors::nearest(&columns, near, 10, &Among::default());
```

Each gives a `value`, whether it is `settled`, and in `without` the records that were closed here and may have mattered. A `View` is read
from the same JSON as a table in TypeScript, and `facts.add_view("level-point@1", &columns, &view, may_read)` lets TypeQL ask for its rows:
`match $p isa level-point, has level $v; $v > 100;`.

`semiring` says what a path or an answer is worth, as `paths` and `readAs` do in TypeScript:

```rust
use cosys_penlog::semiring::{paths, Sets, Shortest};

let links = Graph::of(&log)?.along("road@1", ("from", "to")); // each record with both roles is a link
let far = paths(&links, &["x"], None, &Shortest, |link| miles[&link.record])?;
let why = paths(&links, &["x"], None, &Sets, |link| Sets::of(&link.record))?; // the records that lead there
```

A question of your own is a `Semiring`, with its two operations.

`VersionedTables` makes the [tables of versions](#tables-of-versions) that TypeScript makes:

```rust
let view = View::from_json(&json!({ "concept": "visit@1", "columns": {
    "ward": { "path": "ward", "type": "text" }, "state": { "path": "state", "type": "text" },
} }))?;
let visit = VersionedTable::new("visit", view)?.found_by(&["ward", "state"])?;
let mut tables = VersionedTables::open(&folder.join("tables.db"), &key, vec![visit])?;
tables.follow(&log)?; // once at the start and after every write; it opens only what is new
let open = tables.ask("select id, entity from visit where ward = ?1 and state = 'open'", &[json!("north")])?;
```

Nothing is written through `ask`. `log.heads` finds the latest of one entity without a table.

An app that lets its owner choose the store keeps the name of the one in use in a `Choice`:

```rust
let choice = Choice::at(folder.join("store"));
let engine = open_store(choice.name()?.as_deref().unwrap_or("rocksdb"))?; // yours: what each name stands for
// Later, with the log closed: copies it, compares both stores, and only then changes the name.
choice.change("postgres", &old, &new)?;
```

An error from `name()` is not "none chosen". Show it, and do not open the first store in its place.

`cargo test --locked` there runs it against the same vectors, and with `--features postgres` against the Postgres that
`PENLOG_PG` names. `vectors/disk.json` is the encrypted layer's.

## From 1.3.3 to 1.4.0

A log is stored as before: 1.3.3 and 1.4.0 open each other's logs. Nothing was removed from the API. A SQL table whose `merged` does not fit a record now fails with an error that names the field. New are:

- **Stolen keys and lost devices.** `StolenKeys` and `reportOf` report a key, and `devicesOf` gives each device of a person a key of its own.
- **`Backup`,** which keeps the keys with the log, `folderKeeper` for a folder, and `receiptOf` for a request to erase.
- **`Mailbox`** and `log.sync`, to level the devices of one person, as the crate does.
- **Several programs on one sealed log,** each of which shows what the others redacted at its next read.
- **Merged values.** A kind says by its `archetype` how its records come together, and `records(log, kind).value(entity)` gives the result. `least`, `any`, `every` and `ranked` are new in `@cosys/meta` 1.4.0.
- **Every way to a row.** `sql.derive` and `readAs` say which records an answer rests on, how often, and how closed the most closed of them is.
- **Versions that hold only what changed** (`withDiffs`, `diffRecords`), and tables of versions for SQL, Drizzle (`@cosys/penlog/drizzle`) and Prisma (`@cosys/penlog/prisma`).

Update every device before you use one of these in a log that devices share. A device on 1.3.3 cannot read a version that holds only what changed, and knows of no report of
a stolen key. Two programs on one sealed log both need 1.4.0.

A device counts a stolen key's later records until the report reaches it, and a program other than the one that redacts learns of it at its next read.

**1.4.1 makes single saves on SQLite quick again.** In 1.4.0 a log with large tiles took 3 to 5 times as long to save one record, because of how its table was laid out. A log made with 1.4.0 gets
the new table when 1.4.1 first opens it. That takes about a second for 100,000 records, and the file is larger afterwards, with room that later saves use.

## The other packages

<!-- cosys-packages:start (edit the root README, then node scripts/check-readmes.mjs --write) -->

| Package               | What it is                                                                                                                                                                                                                                     | JSR                                       | npm                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------- |
| `@cosys/crypto`       | Primitives over `@noble`, pinned to exact versions: hashing, signing, ciphers, key agreement, a PIN verifier, base64 and ULIDs.                                                                                                                | [jsr](https://jsr.io/@cosys/crypto)       | [npm](https://www.npmjs.com/package/@cosys/crypto)       |
| `@cosys/record`       | The substrate of an append-only record: timestamps, references and tombstones, signed rows, the registries of kinds, roles and claims, and views.                                                                                              | [jsr](https://jsr.io/@cosys/record)       | [npm](https://www.npmjs.com/package/@cosys/record)       |
| `@cosys/log`          | A typed logger: a closed code catalogue, primitive fields only, a buffered queue that never blocks, a sink the app supplies, and crash capture.                                                                                                | [jsr](https://jsr.io/@cosys/log)          | [npm](https://www.npmjs.com/package/@cosys/log)          |
| `@cosys/qr`           | A QR code encoder with no dependencies: byte mode at level M, versions 1 to 20. It returns the matrix; drawing is yours.                                                                                                                       | [jsr](https://jsr.io/@cosys/qr)           | [npm](https://www.npmjs.com/package/@cosys/qr)           |
| `@cosys/models`       | Models that run on a person's own device: which files to download, their sizes and digests, and the rules of the download. It names no host, opens no connection and runs no model. | [jsr](https://jsr.io/@cosys/models) | [npm](https://www.npmjs.com/package/@cosys/models) |
| `@cosys/peer`         | Sync between devices: identity, pairing, an encrypted wire, a mailbox for delivery while offline, grants, revocation, and erasure with signed receipts.                                                                                        | [jsr](https://jsr.io/@cosys/peer)         | [npm](https://www.npmjs.com/package/@cosys/peer)         |
| `@cosys/mailbox`      | The server side of that mailbox: signed sign-in, five-minute CouchDB tokens that open one mailbox in one direction, and the directory of signed records. It cannot read the mail. No dependencies.                                             | [jsr](https://jsr.io/@cosys/mailbox)      | [npm](https://www.npmjs.com/package/@cosys/mailbox)      |
| `@cosys/piroh`        | Direct, encrypted connections between two devices in Node.js, Bun and Deno, for `@cosys/peer`: they meet through one relay you name and talk directly when their networks allow it. A native addon, installed for you on the common platforms. | [jsr](https://jsr.io/@cosys/piroh)        | [npm](https://www.npmjs.com/package/@cosys/piroh)        |
| `@cosys/posts`        | Posts, reactions, reshares, votes and views as signed rows addressed to an audience.                                                                                                                                                           | [jsr](https://jsr.io/@cosys/posts)        | [npm](https://www.npmjs.com/package/@cosys/posts)        |
| `@cosys/bridge`       | Connects a foreign protocol to the peer network: an inbox, a codec to signed rows that each name their origin, and an outbox. Runs on a server.                                                                                                | [jsr](https://jsr.io/@cosys/bridge)       | [npm](https://www.npmjs.com/package/@cosys/bridge)       |
| `@cosys/plugins`      | A host for WebAssembly plugins: a module runs only if its SHA-256 is the one its manifest pins and it imports only the host functions its manifest grants, one event at a time.                                                                | [jsr](https://jsr.io/@cosys/plugins)      | [npm](https://www.npmjs.com/package/@cosys/plugins)      |
| `@cosys/patro`        | Bikram Sambat dates with no dependencies: AD to BS and back for BS 1970 to 2090, month and year lengths, the fiscal year, and month names in English and Nepali.                                                                               | [jsr](https://jsr.io/@cosys/patro)        | [npm](https://www.npmjs.com/package/@cosys/patro)        |
| `@cosys/meta`         | An SDK for MACER records: records by level, a log that is only ever appended to, merges, models, views, seals and time, with its laws as seeded property tests. No dependencies.                                                               | [jsr](https://jsr.io/@cosys/meta)         | [npm](https://www.npmjs.com/package/@cosys/meta)         |
| `@cosys/cbor`         | Deterministic CBOR, from CBOR.js carried inside the package under its MIT licence, with types for the part the codecs use.                                                                                                                     | [jsr](https://jsr.io/@cosys/cbor)         | [npm](https://www.npmjs.com/package/@cosys/cbor)         |
| `@cosys/prismql`      | Prisma's operations over append-only records, as typed JSON: each is access-checked, and each says whether its answer is settled or which signed commitment it waits for. For Drizzle, Prisma or any SQL driver. | [jsr](https://jsr.io/@cosys/prismql) | [npm](https://www.npmjs.com/package/@cosys/prismql) |
| `@cosys/penlog`       | An append-only database of signed, encrypted records that syncs without a server that decides. Records can be redacted, answers say whether they can still change, and it runs on SQLite, Postgres, RocksDB or DuckDB. It comes with a tutorial. | [jsr](https://jsr.io/@cosys/penlog) | [npm](https://www.npmjs.com/package/@cosys/penlog) |
| `@cosys/inq`          | InQ, the stable database for app developers, built on PenLog: records are added and never changed, every answer says whether it can still change, and devices that write apart come to agree. It comes with a guide. | [jsr](https://jsr.io/@cosys/inq) | [npm](https://www.npmjs.com/package/@cosys/inq) |
| `@cosys/macer`        | The MACER records in TypeScript: types, CBOR codecs over `@cosys/cbor`, validity checks and JSON.                                                                                                                                              | [jsr](https://jsr.io/@cosys/macer)        | [npm](https://www.npmjs.com/package/@cosys/macer)        |
| `@cosys/func`         | A small functional standard library: `pipe`, `Maybe`, `Result`, `List`, `Task`, monoids and groups, and their laws as code that checks them, with a tutorial. No dependencies.                                                                 | [jsr](https://jsr.io/@cosys/func)         | [npm](https://www.npmjs.com/package/@cosys/func)         |
| `@cosys/graphoidal`   | Graphs, hypergraphs and the categories they generate, on `@cosys/func`: search, shortest paths, topological order, paths and walks, with a tutorial.                                                                                           | [jsr](https://jsr.io/@cosys/graphoidal)   | [npm](https://www.npmjs.com/package/@cosys/graphoidal)   |
| `@cosys/parquet`      | Reads local Parquet files, only the columns and rows you name, through a native addon, installed for you on the common platforms.                                                                                                              | [jsr](https://jsr.io/@cosys/parquet)      | [npm](https://www.npmjs.com/package/@cosys/parquet)      |
| `@cosys/arrow-flight` | Starts an Arrow Flight SQL server on this machine over a folder of Parquet files, behind a token, through a native addon, installed for you on the common platforms.                                                                           | [jsr](https://jsr.io/@cosys/arrow-flight) | [npm](https://www.npmjs.com/package/@cosys/arrow-flight) |
| `@cosys/datafusion`   | SQL and Substrait queries over tables you pass in, run by DataFusion through a native addon, installed for you on the common platforms. Queries only.                                                                                          | [jsr](https://jsr.io/@cosys/datafusion)   | [npm](https://www.npmjs.com/package/@cosys/datafusion)   |

<!-- cosys-packages:end -->
