/**
 * Time series: a number in the records of a concept, followed along their stamps. A record may hold one
 * number, or a stretch of them at an even step, and every reader here takes both alike.
 *
 * Bounds such as a count, a least and a greatest are settled, since a record that comes late can only
 * widen them. A mean, a percentile, the latest value and a change from one point to the next can all be
 * moved by a late record, so they are as held.
 *
 * @module
 */
import type { Readable } from '../kernel/log.js';
import type { Tile } from '../kernel/tile.js';
import { type Among, type AsHeld, type Current, type Settled } from './answer.js';
/**
 * Which numbers to follow over time: those at `path` in the records of a concept. A record without a number
 * there is passed over.
 */
export interface Points extends Among {
    readonly concept: string;
    /** The number to follow, or where a record holds a stretch, the list of them. */
    readonly path: string;
    /**
     * The time from one number of a stretch to the next, in the units of the stamps, or the path that says
     * so in the body. The last number is of the record's stamp, since a stretch is recorded when it ends.
     * Without a step a list is passed over.
     */
    readonly step?: number | string;
    /**
     * The longest time that a stretch spans, if there is a rule. With it, asking for an early time leaves
     * out what was recorded much later. What a longer stretch has at that time is then missed.
     */
    readonly longest?: number;
}
/** Numbers over time, gathered into buckets of one length. */
export interface Series extends Points {
    /** The length of a bucket, in the units of the records' stamps. */
    readonly every: number;
    /**
     * How far local time is ahead of the stamps, in their units, so that a day begins at local midnight.
     * At UTC+01:00 with stamps in milliseconds that is 3_600_000.
     */
    readonly offset?: number;
}
/** One number, with the record it is from, whose it is and its stamp. */
export interface Point {
    readonly id: string;
    /** Its place in the stretch, from 0, when the record holds one. */
    readonly place?: number;
    readonly entity: string;
    readonly at: number;
    readonly value: number;
}
/** How many numbers fell in one bucket, and the least and greatest of them. */
export interface Bucket {
    /** Where the bucket begins. */
    readonly at: number;
    readonly count: number;
    readonly least: number;
    readonly greatest: number;
}
/** A bucket with everything a chart needs of it. */
export interface Window extends Bucket {
    readonly mean: number;
    readonly sum: number;
    readonly first: number;
    readonly last: number;
    /** The standard deviation of these values, zero for one of them. */
    readonly deviation: number;
    /** For each percentile asked for, the smallest value that at least that share does not exceed. */
    readonly percentiles: Readonly<Record<string, number>>;
}
/** A stretch without a value, given when gaps are asked for. */
export interface Gap {
    readonly at: number;
    readonly count: 0;
    /** What the way of filling gives, or `null` when there is nothing to fill from. */
    readonly filled: number | null;
}
/** Tells `found` every number of a record that is of the time asked for. `place` is null when it is no list. */
export declare function eachNumber(tile: Tile, row: number, { path, step, from, to }: Omit<Points, 'concept'>, found: (at: number, value: number, place: number | null) => void): void;
/** Every value, oldest first. */
export declare function points(log: Readable, q: Points): Promise<Settled<Point[]>>;
/**
 * One bucket for each stretch of time that has a number. Each is a set of bounds: at least this
 * many, a least at most this, a greatest at least this. A bucket stays and its bounds only widen.
 */
export declare function buckets(log: Readable, s: Series): Promise<Settled<Bucket[]>>;
/** What `windows` works out for each bucket, and what it does where there is none. */
export interface WindowQuery extends Series, Current {
    /** Percentiles to work out, each above 0 and at most 100. */
    readonly percentiles?: readonly number[];
    /**
     * Gives the stretches without a value too: empty, with the last mean before them, or on a straight
     * line between the means on either side. The gaps are those between the first and the last bucket.
     */
    readonly gaps?: 'show' | 'previous' | 'linear';
}
/** Buckets with everything a chart needs. */
export declare function windows(log: Readable, q: WindowQuery): Promise<AsHeld<(Window | Gap)[]>>;
/** Each bucket's bounds and its mean. */
export declare function means(log: Readable, s: Series & Current): Promise<AsHeld<(Bucket & {
    readonly mean: number;
})[]>>;
/** The last value of each entity, up to `to` when that is given. */
export declare function latest(log: Readable, q: Points & Current): Promise<AsHeld<Point[]>>;
/** A number, and how it differs from the one before it. */
export interface Change extends Point {
    /** The value before this one, of the same entity. */
    readonly before: Point;
    readonly change: number;
    /** The change in each `per` of time, or `null` when both have one stamp. */
    readonly rate: number | null;
}
/** How each value differs from the one before it, entity by entity. `per` is a unit of time for the rate. */
export declare function changes(log: Readable, q: Points & Current & {
    readonly per?: number;
}): Promise<AsHeld<Change[]>>;
/** For each value, the mean of its entity's values in the stretch `over` that ends with it. */
export declare function moving(log: Readable, q: Points & Current & {
    readonly over: number;
}): Promise<AsHeld<(Point & {
    readonly mean: number;
    readonly count: number;
})[]>>;
/** A number of one series beside the latest of another. */
export interface Match {
    readonly left: Point;
    /** The other series' last value at or before it, for the same entity, if one is near enough. */
    readonly right: Point | null;
}
/** Puts beside each value of one series the latest of another, such as a setting beside a measurement. */
export declare function matched(log: Readable, q: {
    readonly left: Points & Current;
    readonly right: Points & Current;
    /** How old the right value may be. */
    readonly most?: number;
}): Promise<AsHeld<Match[]>>;
