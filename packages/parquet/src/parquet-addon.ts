/**
 * The real `ParquetBridge` (ADR-0010 amendment of 2026-12-15, issue #852 step 1): local files
 * decoded by vt's Rust addon (`native/parquet`, Arrow and Parquet at the versions DataFusion
 * 55.2 already carries), built from `crates/cosys-parquet` in this repository and placed at
 * `native/parquet.node` beside `src/`, or named by `VT_PARQUET_ADDON`. Values cross as JSON from
 * the addon; binary cells arrive as `{"$bytes": [...]}` and become `Uint8Array` here. Integers
 * past JavaScript's safe range lose precision in JSON numbers: the addon documents the same
 * limit, and snapshot columns that need exact 64-bit ids should not ride this adapter yet.
 * Pushed filters run in the addon (`RowFilter`, with row-group pruning by statistics), so a
 * filter column need not be among the projected columns.
 *
 * @module
 */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { SqlValue } from '@quereus/quereus';

import type { ParquetBridge, ParquetFilter } from './parquet-module.ts';

interface ParquetAddon {
  parquetSchema(path: string): string;
  parquetScan(path: string, projected: string[], filtersJson: string): string;
}

/**
 * Where the addon is looked for when `VT_PARQUET_ADDON` is unset: `native/parquet.node` beside `src/`.
 * Deno runs a package from JSR by its web address, with no folder of its own; there it is
 * `native/parquet.node` in the directory the program was started from.
 */
export const DEFAULT_ADDON: string = import.meta.url.startsWith('file:')
  ? join(dirname(fileURLToPath(import.meta.url)), '..', 'native', 'parquet.node')
  : resolve('native', 'parquet.node');

/**
 * The addon built for this platform, from the `@cosys/parquet-<platform>-<arch>` package npm installs
 * beside this one, or null where there is none. Deno from JSR looks from the working directory.
 */
function prebuilt(): string | null {
  const from = import.meta.url.startsWith('file:')
    ? import.meta.url
    : pathToFileURL(resolve('_')).href;
  try {
    return createRequire(from).resolve(`@cosys/parquet-${process.platform}-${process.arch}`);
  } catch {
    return null;
  }
}

/**
 * The Parquet addon at `env.VT_PARQUET_ADDON`, else a build at `DEFAULT_ADDON`,
 * else the one npm installed for this platform. Null when there is none.
 */
export function loadParquetAddon(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ParquetAddon | null {
  const named = env['VT_PARQUET_ADDON'];
  const path = named || (existsSync(DEFAULT_ADDON) ? DEFAULT_ADDON : prebuilt());
  if (path === null || !existsSync(path)) return null;
  return createRequire(resolve(path))(resolve(path)) as ParquetAddon;
}

/** A `ParquetBridge` over local files through the addon. The file URI is a path. */
export class AddonParquetBridge implements ParquetBridge {
  constructor(private readonly addon: ParquetAddon) {}

  async getSchema(fileUri: string): Promise<{ columns: readonly string[]; rowCount: number }> {
    const parsed = JSON.parse(this.addon.parquetSchema(fileUri)) as {
      columns: { name: string }[];
      rowCount: number;
    };
    return { columns: parsed.columns.map((c) => c.name), rowCount: parsed.rowCount };
  }

  async *scan(
    fileUri: string,
    projectedColumns: readonly string[],
    filters: readonly ParquetFilter[],
  ): AsyncIterable<readonly SqlValue[]> {
    const wire = filters.map((f) => ({
      column: f.column,
      op: f.op,
      value: f.values[0] instanceof Uint8Array ? { $bytes: [...(f.values[0] as Uint8Array)] } : (f.values[0] ?? null),
    }));
    const rows = JSON.parse(
      this.addon.parquetScan(fileUri, [...projectedColumns], JSON.stringify(wire)),
    ) as unknown[][];
    for (const row of rows) yield row.map(revive);
  }
}

const revive = (value: unknown): SqlValue => {
  if (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray((value as { $bytes?: unknown }).$bytes)
  )
    return Uint8Array.from((value as { $bytes: number[] }).$bytes);
  return value as SqlValue;
};
