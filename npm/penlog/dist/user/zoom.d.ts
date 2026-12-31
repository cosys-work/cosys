/**
 * Smaller copies of an array, for looking at much of it at once. Each cell of a copy stands for a few cells of the
 * original, and each of its blocks is a record `made-from` the blocks it was worked out from, so a redaction of one of them
 * takes it along.
 *
 * @module
 */
import type { Draft } from '../kernel/sealed.js';
import { type Readable } from '../kernel/log.js';
import { type Dense, type Grid } from './arrays.js';
import type { Pieces } from './files.js';
/** What a cell of a copy says of those it stands for. `first` suits cells that name a class. */
export type Shown = 'mean' | 'least' | 'greatest' | 'first';
/** One cell for every `by[0]` by `by[1]` and so on. Unknown cells are passed over, and a cell with no other is unknown. */
export declare function shrunk(x: Dense, by: readonly number[], shown?: Shown): Dense;
export interface Smaller {
    /** Where the copy goes, a concept of its own for each. Its blocks may have any size, and its places count cells of the copy. */
    readonly to: Grid;
    /** How many cells of the original, on each axis, one of the copy stands for. */
    readonly by: readonly number[];
    readonly shown?: Shown;
    readonly pieces: Pieces;
    readonly entity: string;
    readonly stamp: number;
}
/**
 * The blocks of a copy that are not there yet, or that were made from other blocks than are current now. Those replace
 * the ones before. Append what it gives, and ask again when the original has grown. A copy of a copy is made the same way.
 */
export declare function smaller(log: Readable, from: Grid, o: Smaller): Promise<Draft[]>;
