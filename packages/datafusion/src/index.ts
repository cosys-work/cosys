/**
 * DataFusion over caller-supplied tables, through the `cosys-datafusion` addon in this
 * repository: tables arrive as JSON
 * (`{ "<name>": { "columns": [["<col>", "text" | "int" | "bool"], ...], "rows": [[...], ...] } }`),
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
export type ColumnType = 'text' | 'int' | 'bool';
/** One table handed in: its columns in order, and each row's values in that order. */
export interface Table {
  readonly columns: readonly (readonly [string, ColumnType])[];
  readonly rows: readonly (readonly (string | number | boolean | null)[])[];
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
  return engine;
}

