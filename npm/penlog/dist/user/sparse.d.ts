/**
 * Blocks of an array that hold few cells. A record lists the places it knows and their numbers, where the list of all
 * numbers would stand.
 *
 * @module
 */
import type { Tile } from '../kernel/tile.js';
import type { Dense } from './arrays.js';
import { type Box } from './shape.js';
/** What a record's body says of such a block. */
export type SparseBlock = {
    /** The places of the cells in the block, counted from 0 with the last axis running fastest, each after the one before. */
    readonly at: readonly number[];
    readonly v: readonly number[];
    /** What all the other cells are, such as 0. Without it the block says nothing of them. */
    readonly rest?: number;
};
/** The cells of an array that are known, or that are not `rest`. */
export declare function sparse({ data }: Dense, rest?: number): SparseBlock;
/** A block as it is read: its cells one by one, or those in a part of it. */
export interface Few {
    readonly at: ArrayLike<number>;
    readonly v: ArrayLike<number>;
    readonly rest: number | undefined;
    /** The cells in a box, `NaN` where the block says nothing. Both are in places of the whole array. */
    inside(start: readonly number[], part: Box): Float64Array;
}
/** The block of a record when it holds few cells, and `null` when what it holds is something else. */
export declare function sparseAt(tile: Tile, path: string, row: number, sizes: readonly number[]): Few | null;
