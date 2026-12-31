/**
 * Arrays of numbers kept as blocks, and arithmetic on them. A record holds one block and says where its
 * first cell lies.
 *
 * A cell that no record gives, or that two records give differently, is unknown. It is `NaN`, it is
 * counted, and whatever is worked out from it is unknown too. Cells are always taken in the order of
 * the array, never as they arrived, so devices that hold the same records get the same digits.
 *
 * @module
 */
import type { Part, Readable } from '../kernel/log.js';
import { type AnyVersion, type AsHeld, type Current, type Now, type Settled } from './answer.js';
import { type Pieces } from './files.js';
import { type Box } from './shape.js';
export type { Box } from './shape.js';
/**
 * An array kept as blocks: each record holds one, and says where its first cell lies. With `current`, a block
 * that supersedes another takes its place, so a new version repeats only the blocks that changed.
 */
export interface Grid extends Current {
    readonly concept: string;
    /** For each axis, the path of the whole number where a block begins, and the block's length. */
    readonly axes: readonly {
        readonly path: string;
        readonly size: number;
    }[];
    /** The path of the cells, the last axis running fastest: a list of numbers, what `sparse` or `putBlock` gave. */
    readonly cells: string;
    /** Where the pieces of large blocks are looked for, in this order. */
    readonly pieces?: Pieces | readonly Pieces[];
    /** Keeps what came from a later place in the first one. */
    readonly keep?: boolean;
}
/** Numbers in memory, the last axis running fastest. */
export interface Dense {
    readonly shape: readonly number[];
    /** `NaN` where a cell is unknown. */
    readonly data: Float64Array;
}
/**
 * The part of an array that lies in a box, with what is not known of it. A cell that is missing or contested
 * is `NaN`.
 */
export interface Slice extends Dense {
    /** Cells no record gives. It only falls. */
    readonly missing: number;
    /** Pairs of records that give one cell two values. Which holds is a choice, and nobody has signed it. */
    readonly contested: readonly (readonly [string, string])[];
    /** Records whose block lies in pieces that no place given has. Their cells here are missing. */
    readonly absent: readonly string[];
}
interface Block {
    readonly id: string;
    /** Where it begins on each axis. */
    readonly start: readonly number[];
    readonly cells: ArrayLike<number>;
    /** Calls back for each run of neighbouring cells inside the box. */
    runs(found: (source: number, target: number, length: number) => void): void;
}
/** A block lies in pieces that no place given has, and the answer has nowhere to say so. */
export declare class AbsentBlock extends Error {
    readonly record: string;
    constructor(record: string);
}
type Old = ReadonlySet<string>;
/** The blocks to leave out. An operation finds them once, and not again for each share it reads. */
export declare const oldOf: (log: Readable, { concept, current, asOf }: Grid) => Promise<Old>;
/** The blocks that touch a box, by id, so every device that holds the same records reads them alike. */
export declare function blocksIn(log: Readable, { concept, axes, cells: path, asOf, pieces, keep }: Grid, box: Box, old: Old): Promise<{
    parts: Part[];
    blocks: Block[];
    absent: string[];
}>;
/** The cells inside a box. Blocks outside it are not read. */
export declare function slice(log: Readable, grid: Grid & Now, box: Box): Promise<AsHeld<Slice>>;
export declare function slice(log: Readable, grid: Grid & AnyVersion, box: Box): Promise<Settled<Slice>>;
export declare function slice(log: Readable, grid: Grid, box: Box): Promise<Settled<Slice> | AsHeld<Slice>>;
/** A new array, each cell worked out from the cells at that place. An axis of length 1 is repeated. */
export declare function elementwise(f: (...cells: number[]) => number, ...given: Dense[]): Dense;
/** How numbers are joined, or anything else: `plus` must not care for order, and `zero` changes nothing under it. */
export interface Ring<T = number> {
    readonly zero: T;
    readonly plus: (a: T, b: T) => T;
    readonly times: (a: T, b: T) => T;
}
/** One whose `one` changes nothing under `times`, so that it can be repeated any number of times, also none. */
export interface Unital<T = number> extends Ring<T> {
    readonly one: T;
    /** Whether two are the same, where `===` cannot tell. */
    readonly same?: (a: T, b: T) => boolean;
}
/** Ordinary arithmetic: products added up, as in multiplying matrices. */
export declare const SUM_PRODUCT: Unital;
/** Shortest paths: a path's steps are added up, and the shortest one is kept. */
export declare const MIN_SUM: Unital;
/** The path whose narrowest step is widest. */
export declare const MAX_MIN: Unital;
/** Joins all the cells along these axes, which the answer no longer has. */
export declare function reduced(x: Dense, axes: readonly number[], ring: Pick<Ring, 'zero' | 'plus'>): Dense;
/** The axes of `a` and of `b` that run together and are joined. `[[1, 0]]` multiplies two matrices. */
export type Pairs = readonly (readonly [ofA: number, ofB: number])[];
/**
 * Multiplies the cells of `a` and `b` that meet on the paired axes and adds up over those. The answer has the axes of `a`
 * that are left, then those of `b`. Another `ring` puts other operations in the place of the two.
 */
export declare function contracted(a: Dense, b: Dense, pairs: Pairs, ring?: Ring): Dense;
/** Unknown cells, with the pairs of records that disagree and those whose block is not here. */
type Gaps = Pick<Slice, 'missing' | 'contested' | 'absent'>;
/**
 * The sum along some axes of an array in the log, without holding all of it. As held, since a block
 * that arrives changes it. A sum that has an unknown cell in it is unknown.
 */
export declare function sums(log: Readable, grid: Grid, box: Box, axes: readonly number[]): Promise<AsHeld<Dense & Gaps>>;
/** The least and the greatest number found. */
export interface Extremes {
    readonly least: number;
    readonly greatest: number;
}
/**
 * The least and the greatest of the cells in a box, `null` when there is none. Settled as bounds: a
 * later block only moves them apart. So both values of a cell that two records dispute count. Of the current
 * blocks they are as held, since a correction can bring them closer. It throws when the pieces of a block are not here.
 */
export declare function extremes(log: Readable, grid: Grid & Now, box: Box): Promise<AsHeld<Extremes | null>>;
export declare function extremes(log: Readable, grid: Grid & AnyVersion, box: Box): Promise<Settled<Extremes | null>>;
export declare function extremes(log: Readable, grid: Grid, box: Box): Promise<Settled<Extremes | null> | AsHeld<Extremes | null>>;
/** An array in the log, or the part of it to use. */
export interface Placed {
    readonly grid: Grid;
    readonly box: Box;
}
/**
 * Contracts two arrays in the log, reading a share of the paired axes at a time, as `contracted` does in memory. The
 * answer itself has to fit in memory. A cell that needs an unknown one is unknown.
 */
export declare function product(log: Readable, a: Placed, b: Placed, pairs: Pairs, ring?: Ring): Promise<AsHeld<Dense & Gaps>>;
