/** Where the cells of an array lie among its numbers, the last axis running fastest. @module */
/** From `low` up to but not including `high`, on each axis. */
export type Box = readonly (readonly [low: number, high: number])[];
export declare const cellsOf: (shape: readonly number[]) => number;
/** For each axis, how far apart two neighbours on it lie. */
export declare function stridesOf(shape: readonly number[]): number[];
/** The place of every cell of `shape`, in order, in an array where the axes lie `strides` apart. */
export declare function placesOf(shape: readonly number[], strides: readonly number[]): Int32Array;
/** The part of a box that an array of this size covers when it begins at `start`, or `null` when it covers none. */
export declare function shared(start: readonly number[], size: readonly number[], box: Box): (readonly [number, number])[] | null;
/** Calls back for each run of neighbouring cells of that part: where it lies in the array, and where in the box. */
export declare function runsOf(start: readonly number[], size: readonly number[], box: Box, found: (source: number, target: number, length: number) => void): void;
