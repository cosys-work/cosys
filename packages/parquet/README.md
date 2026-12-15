# @cosys/parquet

A read-only Parquet virtual table for Quereus, and the bridge that decodes real files behind it.

`ParquetModule` registers on a Quereus database: create a table with declared columns
`USING parquet(fileUri='…')`, and reads scan the file through a `ParquetBridge` adapter with
column projection and pushed filters. Writes are refused; dropping the table forgets the
registration and touches no file. The adapter shipped here, `AddonParquetBridge`, decodes local
files through the `cosys-parquet` Rust addon in this repository (Arrow and Parquet 59.3, the
versions DataFusion 55.2 carries), built and placed at `native/parquet.node` beside `src/`, or
named by `VT_PARQUET_ADDON`. Where no addon is found the loader returns null and the caller
decides whether that is fatal.

```ts
import { Database } from "@quereus/quereus";
import { AddonParquetBridge, loadParquetAddon, openParquetDatabase } from "@cosys/parquet";

const addon = loadParquetAddon();
if (!addon) throw new Error("build crates/cosys-parquet first");
const db = openParquetDatabase(new AddonParquetBridge(addon));
await db.exec(`CREATE TABLE cold (a integer, b text) USING parquet(fileUri='cold.parquet')`);
for await (const row of db.eval("SELECT b FROM cold WHERE a > 1")) console.log(row);
```

Extracted from CoSys vt (`apps/vt/src/bridge/`), where it backs the bridge stack's snapshot
reads. Apache-2.0.
