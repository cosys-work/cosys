---
name: cosys-parquet
description: Read local Parquet files in TypeScript with @cosys/parquet, choosing columns and filtering rows. Use when reading a Parquet snapshot, writing a ParquetBridge for another source, or when a column comes back as "<unsupported ...>".
---

# @cosys/parquet

Reads local Parquet files, a few columns and filtered rows at a time. The reading is done by a Rust addon. npm installs a build of it on Linux (glibc, x64 and arm64), macOS (x64 and arm64) and Windows (x64), so there is nothing to do there.

Deno from JSR has no build of its own: add `npm:@cosys/parquet-linux-x64`, or the name for your platform, to a project with a `node_modules` folder. Anywhere else, build it. From a checkout of [cosys-work/cosys](https://github.com/cosys-work/cosys), on Linux:

```sh
cargo build --release --manifest-path crates/cosys-parquet/Cargo.toml
cp crates/cosys-parquet/target/release/libcosys_parquet.so parquet.node
export VT_PARQUET_ADDON=$PWD/parquet.node
```

On macOS the library ends in `.dylib`, and on Windows it is `cosys_parquet.dll`.

`cold.parquet` here has three rows, with columns `a` (int64) and `b` (text):

```ts
import { AddonParquetBridge, loadParquetAddon } from '@cosys/parquet';

const addon = loadParquetAddon();
if (!addon) throw new Error('no addon for this platform');

const bridge = new AddonParquetBridge(addon);
await bridge.getSchema('cold.parquet'); // => { columns: ['a', 'b'], rowCount: 3 }

const scanned = [];
const above = { column: 'a', op: '>=', values: [2] } as const;
for await (const row of bridge.scan('cold.parquet', ['b'], [above])) scanned.push(row);
scanned; // => [['b'], ['c']]
```

A file or a column that is not there is refused:

```ts
await bridge.getSchema('missing.parquet'); // throws
await Array.fromAsync(bridge.scan('cold.parquet', ['x'], [])); // throws
```

## Rules

- `loadParquetAddon()` gives `null` when there is no addon. Check for it.
- It reads files on this machine only. `fileUri` is a path, and a relative one starts from the working directory.
- Int64, float64, text, boolean and binary columns are read. **Any other type, dates and decimals included, comes back as the text `<unsupported ...>` with no error**, and a filter on it matches nothing. Look at the file's types before trusting a new column.
- Whole numbers past `Number.MAX_SAFE_INTEGER` lose precision.
- A scan holds all its rows in memory. Name the columns you need and pass filters.
- To read from somewhere else, implement `ParquetBridge` (`getSchema` and `scan`).
- For SQL over a folder of Parquet files, use `@cosys/arrow-flight`. For SQL over rows you have read, use `@cosys/datafusion`.

More: [README](../../README.md).
