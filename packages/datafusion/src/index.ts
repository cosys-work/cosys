/**
 * DataFusion over caller-supplied tables, through the `cosys-datafusion` addon in this
 * repository: tables arrive as JSON
 * (`{ "<name>": { "columns": [["<col>", "text" | "int" | "real" | "bool"], ...], "rows": [[...], ...] } }`),
 * or as batches of columns laid out as Arrow's, which the addon holds, so that asking again hands nothing over;
 * SQL runs in DataFusion, rows come back as objects. Values reach SQL only as table rows, never
 * spliced into its text. Queries only: SQL or a Substrait plan that would define a table, write or
 * change the session is refused, and a plan reads only the tables handed in, by name. The addon is built from `crates/cosys-datafusion` and placed at
 * `native/datafusion.node` beside `src/`, or named by `VT_DATAFUSION_ADDON` (the older
 * `VT_VIEWS_ADDON` name is still honoured); `loadDataFusion` is null where no addon is found. npm installs a build of it for the common platforms.
 *
 * @module
 */

import { existsSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The type of a table's column, as the addon reads it. */
export type ColumnType = 'text' | 'int' | 'real' | 'bool';
/** One table handed in: its columns in order, and each row's values in that order. */
export interface Table {
  readonly columns: readonly (readonly [string, ColumnType])[];
  readonly rows: readonly (readonly (string | number | boolean | null)[])[];
}
/** A column as Arrow lays it out. */
export type Column = {
  readonly name: string;
  /** One bit for each row that has a value, the lowest first. Left out when every row has one. */
  readonly valid?: Uint8Array;
} & (
  | { readonly type: 'int'; readonly data: BigInt64Array }
  | { readonly type: 'real'; readonly data: Float64Array }
  /** One bit for each row, the lowest first. */
  | { readonly type: 'bool'; readonly data: Uint8Array }
  /** The UTF-8 of all rows one after another, where each begins, and where the last ends. */
  | { readonly type: 'text'; readonly data: Uint8Array; readonly offsets: Int32Array }
);
/** Rows the addon holds, from `hold`, until nothing refers to them. */
export interface Batch {
  readonly batch: unique symbol;
}
/** A batch to read, and which of its rows. */
export interface Part {
  readonly batch: Batch;
  /** Left out, all are read. */
  readonly rows?: Uint32Array;
}
/** One row of a result, its values by column name. */
export type Row = Readonly<Record<string, string | number | boolean | null>>;

/** Runs SQL over named tables. */
export interface ViewEngine {
  query(tables: Readonly<Record<string, Table>>, sql: string): Promise<Row[]>;
  /**
   * Runs a Substrait plan (protobuf bytes, as `produceSubstrait` returns) over the same tables,
   * answering the same rows as the SQL it was produced from. A plan reads only the tables handed
   * in, by name, and one that would define, write or set anything is refused. Present only where
   * the loaded addon exports it.
   */
  runSubstrait?(tables: Readonly<Record<string, Table>>, plan: Uint8Array): Promise<Row[]>;
  /**
   * Hands columns over once, for any number of `runBatches`. They are copied and checked: a column that
   * is too short or text that is not UTF-8 throws. Present only where the loaded addon exports it.
   */
  hold?(rows: number, columns: readonly Column[]): Batch;
  /**
   * As `runSubstrait`, over batches. A table has one batch at least, which may have no rows, since the
   * batches say what its columns are.
   */
  runBatches?(tables: Readonly<Record<string, readonly Part[]>>, plan: Uint8Array): Promise<Row[]>;
  /**
   * Produces Substrait plan bytes for `sql` over the same tables, under the same read-only rule as
   * `query`. Present only where the loaded addon exports it.
   */
  produceSubstrait?(tables: Readonly<Record<string, Table>>, sql: string): Promise<Uint8Array>;
}

/**
 * Where the addon is looked for when no environment variable names one: `native/datafusion.node` beside `src/`.
 * Deno runs a package from JSR by its web address, with no folder of its own; there it is
 * `native/datafusion.node` in the directory the program was started from.
 */
export const DEFAULT_ADDON: string = import.meta.url.startsWith('file:')
  ? join(dirname(fileURLToPath(import.meta.url)), '..', 'native', 'datafusion.node')
  : resolve('native', 'datafusion.node');

/**
 * The addon built for this platform, from the `@cosys/datafusion-<platform>-<arch>` package npm installs
 * beside this one, or null where there is none. Deno from JSR looks from the working directory.
 */
function prebuilt(): string | null {
  const from = import.meta.url.startsWith('file:')
    ? import.meta.url
    : pathToFileURL(resolve('_')).href;
  try {
    return createRequire(from).resolve(`@cosys/datafusion-${process.platform}-${process.arch}`);
  } catch {
    return null;
  }
}

/**
 * DataFusion through the addon that `VT_DATAFUSION_ADDON` (or the older `VT_VIEWS_ADDON`) names, else a build at `DEFAULT_ADDON`,
 * else the one npm installed for this platform. Null when there is none.
 */
export function loadDataFusion(
  env: Readonly<Record<string, string | undefined>>,
): ViewEngine | null {
  const named = env['VT_DATAFUSION_ADDON']?.trim() || env['VT_VIEWS_ADDON']?.trim();
  const path = named || (existsSync(DEFAULT_ADDON) ? DEFAULT_ADDON : prebuilt());
  if (path === null || !existsSync(path)) return null;
  const addon = createRequire(resolve(path))(resolve(path)) as {
    query(tables: string, sql: string): Promise<string>;
    querySubstrait?(tables: string, plan: Buffer): Promise<string>;
    sqlToSubstrait?(tables: string, sql: string): Promise<Buffer>;
    Batch?: new (rows: number, columns: readonly object[]) => Batch;
    queryBatches?(
      parts: readonly { table: string; batch: Batch; rows?: Uint32Array }[],
      plan: Buffer,
    ): Promise<string>;
  };
  const engine: ViewEngine = {
    query: async (tables, sql) =>
      JSON.parse(await addon.query(JSON.stringify(tables), sql)) as Row[],
  };
  if (addon.querySubstrait)
    engine.runSubstrait = async (tables, plan) =>
      JSON.parse(await addon.querySubstrait!(JSON.stringify(tables), Buffer.from(plan))) as Row[];
  if (addon.sqlToSubstrait)
    engine.produceSubstrait = async (tables, sql) =>
      new Uint8Array(await addon.sqlToSubstrait!(JSON.stringify(tables), sql));
  if (addon.Batch && addon.queryBatches) {
    const Held = addon.Batch;
    engine.hold = (rows, columns) =>
      new Held(
        rows,
        columns.map((c) => ({
          name: c.name,
          type: c.type,
          data: bytesOf(c.data),
          ...(c.type === 'text' && { offsets: bytesOf(c.offsets) }),
          ...(c.valid && { valid: bytesOf(c.valid) }),
        })),
      );
    engine.runBatches = async (tables, plan) => {
      const parts = Object.entries(tables).flatMap(([table, all]) => {
        if (all.length === 0) throw new Error(`${table} has no batch`);
        return all.map((p) => ({ table, ...p }));
      });
      return JSON.parse(await addon.queryBatches!(parts, Buffer.from(plan))) as Row[];
    };
  }
  return engine;
}

const bytesOf = (a: ArrayBufferView): Buffer => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
