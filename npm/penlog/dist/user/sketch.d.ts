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
/**
 * The parts with only the rows that look nearest, about `most` of them. A row whose vector is not packed
 * has no sketch, so it is always among them.
 */
export declare function likely(parts: readonly Part[], q: {
    readonly path: string;
    readonly to: ArrayLike<number>;
    readonly metric?: Metric;
}, most: number): Part[];
