---
name: cosys-parquet
description: Query local Parquet files with SQL through Quereus using @cosys/parquet. Use when reading a Parquet snapshot in TypeScript, joining one with other Quereus tables, writing a ParquetBridge for another source, or when a parquet table is refused or a column comes back as "<unsupported ...>".
---

# @cosys/parquet

Registers a read-only table module on a Quereus database. The reading is done by a Rust addon. npm installs a build of it on Linux (glibc, x64 and arm64), macOS (x64 and arm64) and Windows (x64), so there is nothing to do there.

Deno from JSR has no build of its own: add `npm:@cosys/parquet-linux-x64`, or the name for your platform, to a project with a `node_modules` folder. Anywhere else, build it. From a checkout of [cosys-work/cosys](https://github.com/cosys-work/cosys), on Linux:

```sh
cargo build --release --manifest-path crates/cosys-parquet/Cargo.toml
cp crates/cosys-parquet/target/release/libcosys_parquet.so parquet.node
export VT_PARQUET_ADDON=$PWD/parquet.node
```

On macOS the library ends in `.dylib`, and on Windows it is `cosys_parquet.dll`.

`cold.parquet` here has three rows, with columns `a` (int64) and `b` (text). Declare the same columns in the same order:

```ts
import { AddonParquetBridge, loadParquetAddon, openParquetDatabase } from '@cosys/parquet';

const addon = loadParquetAddon();
if (!addon) throw new Error('no addon for this platform');

const bridge = new AddonParquetBridge(addon);
const db = openParquetDatabase(bridge);
await db.exec(`CREATE TABLE cold (a integer, b text) USING parquet(fileUri='cold.parquet')`);

const rows = [];
for await (const row of db.eval('SELECT b FROM cold WHERE a > 1')) rows.push(row);
rows; // => [{ b: 'b' }, { b: 'c' }]
```

The bridge also works without a database:

```ts
await bridge.getSchema('cold.parquet'); // => { columns: ['a', 'b'], rowCount: 3 }

const scanned = [];
const above = { column: 'a', op: '>=', values: [2] } as const;
for await (const row of bridge.scan('cold.parquet', ['b'], [above])) scanned.push(row);
scanned; // => [['b'], ['c']]
```

A table whose columns differ from the file's is refused, and so is a write:

```ts
await db.exec(`CREATE TABLE wrong (x integer) USING parquet(fileUri='cold.parquet')`); // throws
await db.exec(`INSERT INTO cold VALUES (4, 'd')`); // throws
```

## Rules

- `loadParquetAddon()` gives `null` when there is no addon. Check for it.
- It reads files on this machine only. `fileUri` is a path, and a relative one starts from the working directory.
- Int64, float64, text, boolean and binary columns are read. **Any other type, dates and decimals included, comes back as the text `<unsupported ...>` with no error**, and a filter on it matches nothing. Look at the file's types before trusting a new column.
- Whole numbers past `Number.MAX_SAFE_INTEGER` lose precision.
- A scan holds all its rows in memory. Name the columns you need and filter in the query.
- To read from somewhere else, implement `ParquetBridge` (`getSchema` and `scan`) and pass it to `openParquetDatabase`.

More: [README](../../README.md).
