/**
 * Vectors, searched exactly unless asked otherwise. A tile keeps its vectors side by side, so a search
 * is one pass over plain numbers. `nearest` can measure only the likely ones, which may miss one.
 * `within` never does, since it promises that its answer only grows.
 *
 * @module
 */
import type { Part, Readable } from '../kernel/log.js';
import type { Tile } from '../kernel/tile.js';
import { type Among, type AnyVersion, type AsHeld, type Current, type Now, type Settled } from './answer.js';
/**
 * How far apart two vectors are: `l2` in a straight line, `cosine` by their angle, `dot` by their product.
 * Less is nearer in all three.
 */
export type Metric = 'l2' | 'cosine' | 'dot';
/** Which vectors to search, and for what. A vector of another length than `to` is passed over. */
export interface VectorQuery extends Omit<Among, 'to'>, Current {
    readonly concept: string;
    readonly path: string;
    readonly to: ArrayLike<number>;
    /** `l2` is the straight-line distance, `cosine` is one less the cosine, `dot` is the product negated. */
    readonly metric?: Metric;
    /** Stamps up to and with this. */
    readonly until?: number;
}
export interface WithinQuery extends VectorQuery {
    readonly distance: number;
}
/** A record that a search found, and how far away it is. */
export interface Hit {
    readonly id: string;
    readonly distance: number;
}
/**
 * How far the vector at a place is, among vectors that lie side by side. One of only zeros has no cosine, and gives `NaN`. The
 * arithmetic is the same wherever a vector lies, so devices agree.
 */
export declare function distanceTo(q: Pick<VectorQuery, 'to' | 'metric'>): (data: ArrayLike<number>, place: number) => number;
interface Candidate extends Hit {
    readonly tile: Tile;
    readonly at: number;
}
export declare const nearer: (a: Hit, b: Hit) => number;
/** The rows a search reads. In a search `to` is the vector, so its last stamp is `until`. */
export declare const searched: (log: Readable, { to: _, until, ...q }: VectorQuery) => Promise<Part[]>;
export declare const checked: (vector: ArrayLike<number>) => void;
/** Every row at most this far away, nearest first. */
export declare function allWithin(parts: readonly Part[], q: VectorQuery, most: number): Candidate[];
/** Asks for a quicker search that may miss some. */
export interface Quick {
    /**
     * How many of the likeliest vectors to measure, and never fewer than are asked for. Every one is
     * measured when absent. With it a near one can be missed, and which one can differ between two
     * devices that hold the same records, since each guesses by its own tiles.
     */
    readonly measure?: number;
}
export declare function counted(k: number, measure?: number): void;
/** The `k` nearest rows. */
export declare function nearestOf(parts: readonly Part[], q: VectorQuery, k: number, measure?: number): Candidate[];
/**
 * Every vector at most this far away. A later record adds to them and takes none back, unless only the
 * current ones are asked for.
 */
export declare function within(log: Readable, q: WithinQuery & Now): Promise<AsHeld<Hit[]>>;
export declare function within(log: Readable, q: WithinQuery & AnyVersion): Promise<Settled<Hit[]>>;
export declare function within(log: Readable, q: WithinQuery): Promise<Settled<Hit[]> | AsHeld<Hit[]>>;
/** The `k` nearest here. A nearer one may still arrive, so the answer names what it was read from. */
export declare function nearest(log: Readable, q: VectorQuery & Quick & {
    readonly k: number;
}): Promise<AsHeld<Hit[]>>;
export {};
