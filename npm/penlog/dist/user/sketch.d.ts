/**
 * A quick guess at which vectors are near, so that only those are measured. Each vector is turned by a
 * fixed rotation and kept as one bit for each number: on which side of its tile's middle it lies. With
 * a few numbers beside the bits, that is enough to estimate a distance (RaBitQ, Gao and Long 2024).
 *
 * A sketch belongs to one tile and is made from nothing else, so it never goes stale, needs no
 * training, and is let go of with the tile when a record in it is redacted.
 *
 * @module
 */
import type { Part } from '../kernel/log.js';
import type { Metric } from './vectors.js';
export interface Sketch {
    /** Numbers in a turned vector: a power of two, and at least 8. */
    readonly wide: number;
    /** The tile's middle, and its square. */
    readonly middle: Float64Array;
    readonly square: number;
    /** `wide / 8` bytes for each vector. */
    readonly bits: Uint8Array;
    /** For each vector: the sum of the middle by its signs, and what turns a sum of signs into a product. */
    readonly signs: Float64Array;
    readonly scale: Float64Array;
    /** Its squared distance to the middle, its product with the middle, and its length. */
    readonly away: Float64Array;
    readonly along: Float64Array;
    readonly length: Float64Array;
}
export declare const widthOf: (size: number) => number;
export declare function sketchOf(data: ArrayLike<number>, size: number): Sketch;
/** A question as sketches take it. */
interface Asked {
    readonly size: number;
    readonly metric: Metric;
    /** The vector, turned, and its square. */
    readonly to: Float64Array;
    readonly square: number;
    /** For each byte of a sketch, the sum of the question's numbers under every pattern of signs. */
    readonly sums: Float64Array;
}
export declare function askedOf(q: {
    readonly to: ArrayLike<number>;
    readonly metric?: Metric;
}): Asked;
/** How far the vectors of a sketch are, without the vectors. One of only zeros has no cosine, and gives `NaN`. */
export declare function measuredBy(s: Sketch, { metric, to, square, sums }: Asked): {
    /** About how far. It orders the vectors of all tiles alike, and is no distance. */
    readonly guess: (i: number) => number;
    /** A distance that it is not nearer than. */
    readonly least: (i: number) => number;
};
/**
 * The parts with only the rows that look nearest, about `most` of them. A row whose vector is not packed
 * has no sketch, so it is always among them.
 */
export declare function likely(parts: readonly Part[], q: {
    readonly path: string;
    readonly to: ArrayLike<number>;
    readonly metric?: Metric;
}, most: number): Part[];
export {};
