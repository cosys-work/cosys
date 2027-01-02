# Read a log

Every reader gives `{ standing, value }` and, in a sealed log, `redacted` and `moved`. Read `standing` first. The examples are one
program, over a plain log with ids written by hand, so that the answers are easy to follow. They work alike on a sealed log.

| To ask                                        | Call                                               | Standing             |
| --------------------------------------------- | -------------------------------------------------- | -------------------- |
| records by what is in them                    | `containing`                                       | settled              |
| every version of one thing                    | `versions`, or `history` of `records`              | settled              |
| its latest version                            | `heads`, or `latest` of `records`                  | as-held              |
| one value from all its records                | `value` of `records`                               | as-held              |
| numbers for each hour or day                  | `buckets`                                          | settled, as bounds   |
| averages, percentiles, gaps, changes          | `means`, `windows`, `changes`, `moving`, `matched` | as-held              |
| what came since the last time                 | `streamed`                                         | settled              |
| vectors or texts closer than a distance       | `within`, `alike`                                  | settled              |
| the nearest few                               | `nearest`, `similar`                               | as-held              |
| what a record leads to, or comes from         | `LogGraph`, `paths`                                | settled              |
| a box of an array                             | `slice`, `extremes`, `sums`, `product`             | the call says        |
| the latest of everything as one table or file | `flatFrontier`, `exported`                         | as-held              |
| anything else                                 | `Sql`                                              | the answer says      |
| a screen that searches                        | `VersionedTables`, `versionedReads`                | what the file holds  |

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

## By content, time and distance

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

- Call `sql.ready()` when the app opens, and not before each question.
- Never turn a deferral into an empty result. Show that it waits, or ask with `asHeld`.
- `text` columns take any value as JSON. A number with a fraction is `real`, from `@cosys/datafusion` 0.3.
- A table with `merged` has a row for each entity with what its records come to. A `product` there names every field that the records have.
- To keep an answer on a screen up to date, hold one `sql.follow(query)` and call `next()` after records came. When it says `anew`, drop every row of before: some of them may have been redacted.
- To save a change made on a screen, append what `edited(log, table, { id, set, stamp })` gives. Do not build the new version from the row, which may show only part of the record. When it throws that a later version is held, show that one.
- When someone doubts a row, `sql.derive(query, { where: row })` gives every way it came about, and `readAs` reads them through a semiring: `COUNTED`, `SETS`, `trusting(authors)`, or `{ ring, of }`. `levelOf` says how closed a row is. `sql.why(query, row)` also takes a `having`, and is slow.
- To answer only from people a reader trusts, read `writtenBy(log, authors)`.

## Tables for a screen that searches

A screen that searches by what is in the records, and often, reads a table of versions in a SQLite file of its own. `follow` brings it up
to the log.

```ts
import { VersionedTables } from '@cosys/penlog';

const shown = new Database(':memory:'); // in an app a file opened with SQLCipher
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
      columns: { place: { path: 'place', type: 'text' }, degrees: { path: 'degrees', type: 'int' } },
      foundBy: [['place']],
    },
  },
});
await tables.follow(); // at the start and after every write
shown.prepare("select id from reading where place = 'roof' and degrees > 111 order by stamp").all();
// => [{ id: 'b' }, { id: 'd' }]
```

- `reading` has the versions in force and `reading_versions` all of them, with `stamp` and `replaced_at`. Never write to the file.
- What is redacted leaves it at the next `follow`, so call that after a `pull` and a `redact` too.
- With a PrismQL schema, `versionedReads({ log, run, schema, offers })` makes them all. `offers: { drizzle: drizzleWith(sqlite) }` from `@cosys/penlog/drizzle`, or `prisma: prismaWith(client)` from `@cosys/penlog/prisma`, gives typed tables. Hand over your own copy of the library.
- To write and read through a schema with access rules, [give the log to PrismQL](https://github.com/cosys-work/cosys/blob/main/packages/penlog/README.md#create-and-ask-with-prismql).

More: [other ways to read](https://github.com/cosys-work/cosys/blob/main/packages/penlog/README.md#other-ways-to-read), [arrays](https://github.com/cosys-work/cosys/blob/main/packages/penlog/README.md#arrays), [SQL](https://github.com/cosys-work/cosys/blob/main/packages/penlog/README.md#sql), [Drizzle and Prisma](https://github.com/cosys-work/cosys/blob/main/packages/penlog/README.md#read-them-with-drizzle-or-prisma).
