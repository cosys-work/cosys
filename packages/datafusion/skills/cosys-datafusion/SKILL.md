---
name: cosys-datafusion
description: Run SQL or Substrait plans over in-memory tables with @cosys/datafusion. Use when TypeScript data needs a join, group or window that is easier in SQL, when a query must be kept from writing anything, when moving a plan between engines, or when loadDataFusion returns null.
---

# @cosys/datafusion

Runs one query at a time over tables you pass in, using DataFusion. The engine is a Rust addon. npm installs a build of it on Linux (glibc, x64 and arm64), macOS (x64 and arm64) and Windows (x64), so there is nothing to do there.

Deno from JSR has no build of its own: add `npm:@cosys/datafusion-linux-x64`, or the name for your platform, to a project with a `node_modules` folder. Anywhere else, build it. From a checkout of [cosys-work/cosys](https://github.com/cosys-work/cosys), on Linux, with `protoc` installed:

```sh
cargo build --release --manifest-path crates/cosys-datafusion/Cargo.toml
cp crates/cosys-datafusion/target/release/libcosys_datafusion.so datafusion.node
export VT_DATAFUSION_ADDON=$PWD/datafusion.node
```

On macOS the library ends in `.dylib`, and on Windows it is `cosys_datafusion.dll`.

```ts
import process from 'node:process';
import { loadDataFusion, type Table } from '@cosys/datafusion';

const engine = loadDataFusion(process.env);
if (!engine) throw new Error('no addon for this platform');

const visits: Table = {
  columns: [['town', 'text'], ['n', 'int'], ['open', 'bool']],
  rows: [['Ilam', 3, true], ['Ilam', 4, true], ['Jomsom', 5, false], ['Pokhara', null, true]],
};

await engine.query({ visits }, 'SELECT town, sum(n) AS total FROM visits WHERE open GROUP BY town ORDER BY town');
// => [{ town: 'Ilam', total: 7 }, { town: 'Pokhara', total: null }]
```

Put values that come from people in a table and join on it. They never become part of the SQL:

```ts
const wanted: Table = { columns: [['town', 'text']], rows: [["Jomsom' OR 1=1"], ['Jomsom']] };

await engine.query({ visits, wanted }, 'SELECT v.n FROM visits v JOIN wanted w ON v.town = w.town');
// => [{ n: 5 }]
```

A statement that would define, write or set anything is refused:

```ts
await engine.query({ visits }, 'DROP TABLE visits'); // throws
await engine.query({ visits }, 'CREATE TABLE t AS SELECT 1'); // throws
```

The same query can travel as a Substrait plan, in bytes:

```ts
const plan = await engine.produceSubstrait!({ visits }, 'SELECT n FROM visits WHERE n > 3 ORDER BY n');
await engine.runSubstrait!({ visits }, plan); // => [{ n: 4 }, { n: 5 }]
```

## Rules

- `loadDataFusion(env)` gives `null` when there is no addon. Check for it.
- A column is `text`, `int` or `bool`, and a cell may be `null`. There is no decimal input type: scale to whole numbers, or cast from text in the query.
- A row's cells follow the order of `columns`. A cell of the wrong type is an error.
- Tables are sent as JSON on every call and forgotten afterwards. Send only the rows a query needs.
- Whole numbers past `Number.MAX_SAFE_INTEGER` lose precision.
- `runSubstrait` and `produceSubstrait` are missing on an older addon, which is why they are optional.
- Without `ORDER BY`, rows come in no fixed order.

More: [README](../../README.md).
