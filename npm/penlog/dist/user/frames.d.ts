/**
 * A list of numbers over all versions of an entity, as two tensors:
 *
 *     pool   [leaves, leaf]         each leaf once, in the narrowest kind of number that holds them all
 *     index  [versions, per list]   which leaf of the pool stands at each place of each version
 *
 * This is a persistent vector of a functional language with its pointers written as a column of numbers. A version is
 * `pool[index[v]]`, one gather in any tensor library, whatever came before it. A version costs the leaves that changed and its
 * row of the index, and two versions are compared by their rows alone.
 *
 * @module
 */
import { type Rec } from '@cosys/meta';
import { type CellKind, type Cells } from '../kernel/tile.js';
import { type Wholes } from '../kernel/wholes.js';
import type { Unmade } from './diff-records.js';
/** A list of numbers over the versions of an entity. */
export interface Frames {
    /** The versions, by stamp and then by id: one for each row of the index. */
    readonly ids: readonly string[];
    readonly stamps: Float64Array;
    /** How many numbers each version has, and how many a leaf has. The last leaf is filled up with zeros. */
    readonly length: number;
    readonly leaf: number;
    readonly cells: CellKind;
    readonly pool: Cells;
    readonly index: Uint32Array;
}
/** The numbers of one version, by its place among `ids`. */
export declare function frame(f: Frames, at: number): Cells;
/** All versions as one array of versions by numbers, such as `[time, cells]`. */
export declare function stacked(f: Frames): {
    readonly shape: [number, number];
    readonly data: Cells;
};
/**
 * The places of the leaves that may differ between two versions. Only the index is looked at. A leaf that changed and changed
 * back is named too.
 */
export declare function changedLeaves(f: Frames, a: number, b: number): number[];
/** The numbers at a path in these versions of one entity. */
export declare function framesOf(versions: readonly Rec[], path: string, leaf: number | undefined, wholes: Wholes): Promise<{
    readonly frames: Frames;
    readonly without: Unmade[];
}>;
