/**
 * A concept read as a table: named columns, each a path into the record. Tiles never change, so the
 * rows taken out of one are kept beside it.
 *
 * @module
 */

import { bytesToHex, sha256Bytes } from '@cosys/crypto';
import { canonicalJson, type HeldCut } from '@cosys/prismql';

import { closedRows, type Lost, type Part } from '../kernel/log.ts';
import type { Tile } from '../kernel/tile.ts';

/** One column of a table: where in a record its value is, and what type it shows. */
export interface Column {
  /**
   * A path into the body, with `.` between keys; or the record's own `@id`, `@author`, `@stamp` or
   * `@entity`; or `@ref.<role>`, the target it points at in that role when there is exactly one.
   */
  readonly path: string;
  /**
   * A value of another type is null. A `text` column takes any value, written as JSON when it is no
   * text, so a number with a fraction is read with `cast(x as double)`.
   */
  readonly type: 'text' | 'int' | 'bool';
}

/**
 * A concept read as a table, with a row for each record, or only for the latest versions when `frontier` is
 * given.
 */
export interface Table {
  readonly concept: string;
  readonly columns: Readonly<Record<string, Column>>;
  /**
   * Only the latest version of each entity: one (`head`), or all that stand beside each other (`tips`). A
   * query of such a table is never settled unless it is asked under a close.
   */
  readonly frontier?: 'head' | 'tips';
}

/** What one place in a table holds. `null` stands for a value that is missing or of another type. */
export type Cell = string | number | boolean | null;

function cellOf(tile: Tile, at: number, { path, type }: Column): Cell {
  let v: unknown;
  if (path.startsWith('@ref.')) {
    const found = tile.refs(at).filter((x) => x.role === path.slice(5));
    v = found.length === 1 ? found[0]?.target : null;
  } else v = tile.value(path, at);
  return shown(v, type);
}

/** What a column of this type shows of a value. */
export function shown(v: unknown, type: Column['type']): Cell {
  if (v === undefined || v === null) return null;
  if (type === 'int') return Number.isSafeInteger(v) ? (v as number) : null;
  if (type === 'bool') return typeof v === 'boolean' ? v : null;
  return typeof v === 'string' ? v : canonicalJson(v);
}

const kept = new WeakMap<Tile, Map<string, Cell[][]>>();

export function rowsOf({ tile, rows }: Part, columns: readonly Column[]): Cell[][] {
  let byColumns = kept.get(tile);
  if (!byColumns) kept.set(tile, (byColumns = new Map()));
  const key = JSON.stringify(columns.map((c) => [c.path, c.type]));
  let all = byColumns.get(key);
  if (!all) {
    all = Array.from({ length: tile.count }, (_, at) => columns.map((c) => cellOf(tile, at, c)));
    byColumns.set(key, all);
  }
  const found = all;
  return rows.length === tile.count ? found : rows.map((at) => found[at] as Cell[]);
}

/** The part with only the rows that pass. */
export function only(part: Part, test: (at: number) => boolean): Part {
  const { tile, rows, closed } = part;
  return {
    tile,
    rows: rows.filter(test),
    ...(closed && {
      closed: {
        sealed: closed.sealed.filter(test),
        redacted: closed.redacted.filter(test),
        moved: closed.moved.filter(test),
        invalid: closed.invalid.filter(test),
      },
    }),
  };
}

/** The part for a reader that asks only which records exist: those it cannot read are among them. */
export const existing = (part: Part): Part =>
  part.closed
    ? {
        tile: part.tile,
        rows: [...part.rows, ...closedRows(part.closed)].sort((a, b) => a - b),
      }
    : part;

const idsAt = (parts: readonly Part[], rows: (p: Part) => readonly number[]): string[] =>
  parts.flatMap((p) => rows(p).map((at) => p.tile.ids[at] as string)).sort();

/** The records whose content was redacted, or moved away from here. */
export const lostIn = (parts: readonly Part[]): Lost => ({
  redacted: idsAt(parts, (p) => p.closed?.redacted ?? []),
  moved: idsAt(parts, (p) => p.closed?.moved ?? []),
});

/** Cuts named lately, by the tiles they cover. Tiles never change, so neither does the name of all their records. */
const CUTS = 32;
const cuts = new Map<string, HeldCut>();

/** Names the set of records an answer was read from: equal on every device that holds the same ones. */
export function cutOf(parts: readonly Part[]): HeldCut {
  const whole = parts.every((p) => p.rows.length === p.tile.count);
  const name = whole
    ? parts
        .map((p) => p.tile.id)
        .sort()
        .join()
    : '';
  const known = whole ? cuts.get(name) : undefined;
  if (known) return known;
  const ids = idsAt(parts, (p) => p.rows);
  const cut = {
    size: ids.length,
    digest: bytesToHex(sha256Bytes(new TextEncoder().encode(ids.join('\n')))),
  };
  if (whole) {
    cuts.set(name, cut);
    if (cuts.size > CUTS) cuts.delete(cuts.keys().next().value as string);
  }
  return cut;
}
