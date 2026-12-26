# @cosys/datafusion

DataFusion over caller-supplied tables, through the `cosys-datafusion` Rust addon in this
repository: tables arrive as JSON, SQL runs in DataFusion 55.2, rows come back as objects.
Values reach SQL only as table rows, never spliced into its text. Queries only: SQL or a Substrait
plan that would define a table, write or change the session is refused, and a plan reads only the
tables handed in, by name.

```ts
import { loadDataFusion } from "@cosys/datafusion";

const engine = loadDataFusion(process.env); // null where the addon is not built
const rows = engine
  ? await engine.query(
      { t: { columns: [["a", "int"]], rows: [[1], [2]] } },
      "SELECT a FROM t WHERE a > 1",
    )
  : [];
```

The addon is built from `crates/cosys-datafusion` and placed at `native/datafusion.node`
beside `src/`, or named by `VT_DATAFUSION_ADDON` (the older `VT_VIEWS_ADDON` name is still
honoured). Extracted from CoSys vt (`apps/vt/src/views/views.ts`, where election-specific
projections stay with the app). Apache-2.0.
