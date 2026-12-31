/**
 * Columns as Arrow lays them out, made from a tile. An engine that takes them reads the bytes where they
 * are, so a question hands it nothing but which rows to read.
 *
 * @module
 */

import type { Cell, Column } from './table.ts';
import type { Rows } from './views.ts';

/** A column of a batch, as `@cosys/datafusion` takes it. */
export type Laid = {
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

const encoder = new TextEncoder();

function texts(cells: readonly Cell[]): { data: Uint8Array; offsets: Int32Array } {
  const offsets = new Int32Array(cells.length + 1);
  // One string encoded at once is many times faster than each by itself. Where all of it is ASCII, a
  // text ends as many bytes on as it has characters.
  const data = encoder.encode(cells.map((c) => c ?? '').join(''));
  let at = 0;
  for (const [i, c] of cells.entries()) offsets[i + 1] = at += (c as string | null)?.length ?? 0;
  if (at === data.length) return { data, offsets };
  at = 0;
  for (const [i, c] of cells.entries())
    offsets[i + 1] = at += c === null ? 0 : encoder.encode(c as string).length;
  return { data, offsets };
}

/** Whole numbers of 64 bits, written as two halves: a `BigInt` for each would take most of the time. */
function ints(cells: readonly Cell[]): BigInt64Array {
  const halves = new Uint32Array(cells.length * 2);
  for (const [i, c] of cells.entries()) {
    const n = (c as number | null) ?? 0;
    halves[i * 2] = n >>> 0;
    halves[i * 2 + 1] = Math.floor(n / 2 ** 32) >>> 0;
  }
  return new BigInt64Array(halves.buffer);
}

function bits(cells: readonly Cell[], set: (c: Cell) => boolean): Uint8Array {
  const out = new Uint8Array(Math.ceil(cells.length / 8));
  for (const [i, c] of cells.entries())
    if (set(c)) out[i >> 3] = (out[i >> 3] as number) | (1 << (i & 7));
  return out;
}

/** Cells of one type, in Arrow's layout. A text may not be half a character, as no record's is. */
export function laid(name: string, type: Column['type'], cells: readonly Cell[]): Laid {
  const base = { name, ...(cells.includes(null) && { valid: bits(cells, (c) => c !== null) }) };
  if (type === 'int') return { ...base, type, data: ints(cells) };
  if (type === 'real')
    return { ...base, type, data: Float64Array.from(cells, (c) => (c as number | null) ?? 0) };
  if (type === 'bool') return { ...base, type, data: bits(cells, (c) => c === true) };
  return { ...base, type, ...texts(cells) };
}

/** Every row that a tile gives, in the columns a table asks for. */
export const columnsOf = (rows: Rows, columns: Readonly<Record<string, Column>>): Laid[] =>
  Object.entries(columns).map(([name, column]) => {
    const cell = rows.cell(column);
    return laid(
      name,
      column.type,
      Array.from({ length: rows.count }, (_, row) => cell(row)),
    );
  });
