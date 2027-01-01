/**
 * Large blocks of an array, such as a raster tile. Its numbers lie beside the log in encrypted pieces, as a file's do, and
 * the record's body holds what finds and opens them. They are laid out in chunks, each a small block of its own, so a
 * part of the block is read with the pieces it touches and no others.
 *
 * @module
 */
import { type CellKind } from '../kernel/tile.js';
import { type FileRef, type Pieces } from './files.js';
import { type Box } from './shape.js';
/** What a record's body says of a block. It stands where the list of numbers would, such as at a grid's `cells`. */
export type BlockRef = FileRef & {
    readonly cells: CellKind;
    readonly shape: readonly number[];
    readonly chunk: readonly number[];
};
export declare function isBlock(x: unknown): x is BlockRef;
export interface BlockOptions {
    readonly shape: readonly number[];
    /** The last axis runs fastest. `NaN` says that a cell is not known. */
    readonly data: ArrayLike<number>;
    /** The kind of number to keep. The narrowest that holds them all exactly when absent. */
    readonly cells?: CellKind;
    /** The size of a chunk on each axis, for a block that is mostly read along one of them. */
    readonly chunk?: readonly number[];
}
/** Keeps a block's pieces. Append a record with the answer in its body once this has returned. */
export declare function putBlock(to: Pieces, o: BlockOptions): Promise<BlockRef>;
/** The cells of a block inside a box, given in the block's own places from 0, or all of them. Only the pieces they lie in are read. */
export declare function blockCells(from: Pieces | readonly Pieces[], block: BlockRef, box?: Box, options?: {
    readonly keep?: boolean;
}): Promise<{
    readonly shape: readonly number[];
    readonly data: Float64Array;
}>;
