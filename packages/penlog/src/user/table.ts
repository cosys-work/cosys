/**
 * A concept read as a table: named columns, each a path into the record. Tiles never change, so the
 * rows taken out of one are kept beside it.
 *
 * @module
 */

import { bytesToHex, sha256Bytes } from '@cosys/crypto';
import type { Archetype, ArchetypeName } from '@cosys/meta';
import { canonicalJson, type HeldCut } from '@cosys/prismql';

import { closedRows, type Lost, type Part } from '../kernel/log.ts';
import type { Each } from './views.ts';

/** One column of a table: where in a record its value is, and what type it shows. */
export interface Column {
  /**
   * A path into the body, with `.` between keys; or the record's own `@id`, `@author`, `@stamp` or
   * `@entity`; or `@ref.<role>`, the target it points at in that role when there is exactly one. A table with
   * `each` has more, which `Each` lists.
   */
  readonly path: string;
  /**
   * A value of another type is null. `real` is any number, and `int` a whole one. A `text` column takes
   * any value, written as JSON when it is no text.
   */
  readonly type: 'text' | 'int' | 'real' | 'bool';
}

/**
 * A concept read as a table, with a row for each record, or only for the latest versions when `frontier` is
 * given.
 */
export interface Table {
  readonly concept: string;
  readonly columns: Readonly<Record<string, Column>>;
  /** What a row is, where it is not a whole record: a number of a series, a cell of an array, or a link. */
  readonly each?: Each;
  /**
   * Only the latest version of each entity: one (`head`), or all that stand beside each other (`tips`). A
   * query of such a table is never settled unless it is asked under a close.
   */
  readonly frontier?: 'head' | 'tips';
  /**
   * A row for each entity, with what its records come to by this archetype, as `value` of `records` gives it. A column's path goes into that, or is
   * `@entity`. As with `frontier`, a query of it is never settled unless it is asked under a close.
   */
  readonly merged?: Archetype | ArchetypeName;
}

/** What one place in a table holds. `null` stands for a value that is missing or of another type. */
export type Cell = string | number | boolean | null;

/** What a column of this type shows of a value. */
export function shown(v: unknown, type: Column['type']): Cell {
  if (v === undefined || v === null) return null;
  if (type === 'int') return Number.isSafeInteger(v) ? (v as number) : null;
  if (type === 'real') return typeof v === 'number' ? v : null;
  if (type === 'bool') return typeof v === 'boolean' ? v : null;
  return typeof v === 'string' ? v : canonicalJson(v);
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

/** Which records a part has, for whoever says what an answer was read from. */
export type RowsOf = Pick<Part, 'rows' | 'closed'> & {
  readonly tile: Pick<Part['tile'], 'id' | 'count' | 'ids'>;
};

const idsAt = (parts: readonly RowsOf[], rows: (p: RowsOf) => readonly number[]): string[] =>
  parts.flatMap((p) => rows(p).map((at) => p.tile.ids[at] as string)).sort();

/** The records whose content was redacted, or moved away from here. */
export const lostIn = (parts: readonly RowsOf[]): Lost => ({
  redacted: idsAt(parts, (p) => p.closed?.redacted ?? []),
  moved: idsAt(parts, (p) => p.closed?.moved ?? []),
});

/** Cuts named lately, by the tiles they cover. Tiles never change, so neither does the name of all their records. */
const CUTS = 32;
const cuts = new Map<string, HeldCut>();

/** With more rows left out than this, a set of records is not remembered. */
const MOST_LEFT_OUT = 4096;

/** The tiles and the rows left out of each, which say exactly which records these are, or `null` for too many. */
function nameOf(parts: readonly RowsOf[]): string | null {
  const names: string[] = [];
  const left = parts.reduce((n, p) => n + p.tile.count - p.rows.length, 0);
  if (left > MOST_LEFT_OUT) return null;
  for (const { tile, rows } of parts) {
    if (rows.length === tile.count) {
      names.push(tile.id);
      continue;
    }
    const here = new Uint8Array(tile.count);
    for (const at of rows) here[at] = 1;
    const out: number[] = [];
    here.forEach((x, at) => x === 0 && out.push(at));
    names.push(`${tile.id}-${out.join('-')}`);
  }
  return names.sort().join();
}

/** Names the set of records an answer was read from: equal on every device that holds the same ones. */
export function cutOf(parts: readonly RowsOf[]): HeldCut {
  const name = nameOf(parts);
  const known = name === null ? undefined : cuts.get(name);
  if (known) return known;
  const ids = idsAt(parts, (p) => p.rows);
  const cut = {
    size: ids.length,
    digest: bytesToHex(sha256Bytes(new TextEncoder().encode(ids.join('\n')))),
  };
  if (name !== null) {
    cuts.set(name, cut);
    if (cuts.size > CUTS) cuts.delete(cuts.keys().next().value as string);
  }
  return cut;
}
