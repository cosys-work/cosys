/**
 * Where links lead, and at what worth. A link is a cell of a sparse array: its row is where it starts, its column where it
 * ends. To go one step is to contract what was found so far with that array, and to go all the way is to do it until
 * nothing changes. Which `Ring` the contraction uses is the question: what can be reached, how far it is, or which
 * records say so.
 *
 * @module
 */
import type { Readable } from '../kernel/log.js';
import { type AsHeld, type Current, type Settled } from './answer.js';
import { type Unital } from './arrays.js';
import type { Pieces } from './files.js';
import { type Each } from './views.js';
export interface Link {
    /** The record that says so. */
    readonly record: string;
    readonly from: string;
    readonly to: string;
    /** 1 when a `Links` names no `weight`. */
    readonly weight: number;
}
/**
 * Which links there are. An end is `@id`, `@entity`, `@ref.<role>` for each record named in that role, `@ref` for each named
 * in any, or a path in the body. With `each` it is a path of that view, so a sparse matrix is read by its `@at.<axis>`.
 */
export interface Links {
    readonly concept: string;
    readonly each?: Each;
    readonly from: string;
    readonly to: string;
    /** The path of a number. A record without one gives no link. */
    readonly weight?: string;
    /** Where the pieces of large blocks are looked for. */
    readonly pieces?: Pieces | readonly Pieces[];
}
/** What a path is worth. `ring.times` follows one link after another, and `ring.plus` joins two paths to one place. */
export interface Worth<T> {
    readonly ring: Unital<T>;
    readonly of: (link: Link) => T;
    /** Whether a link that comes later only moves the worth one way, so that what is known stays true as a bound. */
    readonly settles?: boolean;
}
/** Whether there is a path. */
export declare const REACHED: Worth<boolean>;
/** The length of the shortest path, which a later link can only make less. */
export declare const SHORTEST: Worth<number>;
/** The narrowest link of the widest path, which a later link can only make more. */
export declare const WIDEST: Worth<number>;
/** The products of the weights along each path, added up. Without weights, how many paths there are. No path may go round. */
export declare const TOTAL: Worth<number>;
/** A path, and the records that say each of its links. */
export interface Route {
    readonly length: number;
    readonly records: readonly string[];
}
/** A shortest path itself. Of two as long it is the one with fewer links, then the one whose records come first, on every device. */
export declare const ROUTE: Worth<Route | null>;
type Sets = readonly (readonly string[])[];
/**
 * Why a place is reached: every least set of records that is enough by itself. A place stays reached as long as one of its sets
 * is held whole. There can be very many, so it is for a few links, and it throws above a thousand.
 */
export declare const WHY: Worth<Sets>;
export interface PathQuery<T> extends Current {
    readonly from: string | readonly string[];
    /** The links to take, of several kinds when it is a list. For both ways, give each kind twice with its ends swapped. */
    readonly along: Links | readonly Links[];
    readonly worth: Worth<T>;
    /** Gives only these places. */
    readonly to?: readonly string[];
    /** How many links a path may have. */
    readonly most?: number;
}
/**
 * What every place that can be reached is worth. The places it starts from are among them, at the worth of a path with no links.
 * It throws when a path that goes round makes the worth better at each turn, as with a length below zero.
 */
export declare function paths<T>(log: Readable, q: PathQuery<T>): Promise<Settled<ReadonlyMap<string, T>> | AsHeld<ReadonlyMap<string, T>>>;
export {};
