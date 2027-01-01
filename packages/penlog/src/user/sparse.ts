/**
 * Blocks of an array that hold few cells. A record lists the places it knows and their numbers, where the list of all
 * numbers would stand.
 *
 * @module
 */

import type { Tile } from '../kernel/tile.ts';
import type { Dense } from './arrays.ts';
import { cellsOf, stridesOf, type Box } from './shape.ts';

/** What a record's body says of such a block. */
export type SparseBlock = {
  /** The places of the cells in the block, counted from 0 with the last axis running fastest, each after the one before. */
  readonly at: readonly number[];
  readonly v: readonly number[];
  /** What all the other cells are, such as 0. Without it the block says nothing of them. */
  readonly rest?: number;
};

/** The cells of an array that are known, or that are not `rest`. */
export function sparse({ data }: Dense, rest?: number): SparseBlock {
  const at: number[] = [];
  data.forEach((x, i) => {
    if (Number.isNaN(x) && rest !== undefined)
      throw new Error('a cell that is not known cannot be told from the rest');
    if (!Number.isNaN(x) && x !== rest) at.push(i);
  });
  const v = at.map((i) => data[i] as number);
  return rest === undefined ? { at, v } : { at, v, rest };
}

/** A block as it is read: its cells one by one, or those in a part of it. */
export interface Few {
  readonly at: ArrayLike<number>;
  readonly v: ArrayLike<number>;
  readonly rest: number | undefined;
  /** The cells in a box, `NaN` where the block says nothing. Both are in places of the whole array. */
  inside(start: readonly number[], part: Box): Float64Array;
}

/** The block of a record when it holds few cells, and `null` when what it holds is something else. */
export function sparseAt(
  tile: Tile,
  path: string,
  row: number,
  sizes: readonly number[],
): Few | null {
  const at = tile.cells(`${path}.at`, row);
  const v = at && tile.cells(`${path}.v`, row);
  const other = tile.value(`${path}.rest`, row);
  if (!v || v.length !== at.length || (other !== undefined && typeof other !== 'number'))
    return null;
  const cells = cellsOf(sizes);
  for (let i = 0; i < at.length; i++) {
    const place = at[i] as number;
    if (
      !Number.isSafeInteger(place) ||
      place >= cells ||
      place <= (i > 0 ? (at[i - 1] as number) : -1)
    )
      return null;
  }
  const rest = other as number | undefined;
  return {
    at,
    v,
    rest,
    inside: (start, part) => {
      const shape = part.map(([low, high]) => high - low);
      const strides = stridesOf(shape);
      const inBlock = stridesOf(sizes);
      const out = new Float64Array(cellsOf(shape)).fill(rest ?? NaN);
      cells: for (let i = 0; i < at.length; i++) {
        let left = at[i] as number;
        let to = 0;
        for (let a = 0; a < sizes.length; a++) {
          const by = inBlock[a] as number;
          const step = Math.floor(left / by);
          left -= step * by;
          const place = step + (start[a] as number) - (part[a] as Box[number])[0];
          if (place < 0 || place >= (shape[a] as number)) continue cells;
          to += place * (strides[a] as number);
        }
        out[to] = v[i] as number;
      }
      return out;
    },
  };
}
