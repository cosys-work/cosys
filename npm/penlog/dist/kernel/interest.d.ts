/**
 * What a device takes from others. It says what the device does not have: a record outside
 * its interest was never asked for, which is something else than a record that has not come.
 *
 * An interest is a set of names, so interests are ordered by containment like any other set.
 *
 * @module
 */
import { type Order } from './order.js';
import type { Tile } from './tile.js';
/**
 * A record is taken when any one of these names it: its concept, its entity, or an id that one of its refs
 * points at. So every name added takes more. That is unlike a scan, whose lists each narrow it.
 *
 * It tells whoever is asked what this device looks for.
 */
export interface Interest {
    readonly concepts?: readonly string[];
    readonly entities?: readonly string[];
    readonly targets?: readonly string[];
}
/** An interest, or `null` for everything there is. */
export type Takes = Interest | null;
/** The interest with its names sorted and each there once, so that one interest has one text. */
export declare function interestOf(x: Interest): Interest;
/** The least interest that contains both. */
export declare const joined: (a: Takes, b: Takes) => Takes;
/** How one interest stands to another: `contains` when it takes all that the other takes, and more. */
export declare function interestOrder(a: Takes, b: Takes): Order;
/** Whether `a` takes all that `b` takes. */
export declare const covers: (a: Takes, b: Takes) => boolean;
/**
 * What was asked of a source that the source itself does not take. `null` when there is nothing of the
 * kind, and `'the rest'` when everything was asked of one that takes only some.
 */
export type Lack = Interest | 'the rest' | null;
export declare function lackOf(asked: Takes, takes: Takes): Lack;
/** Whether some record in the tile is one the interest takes. A tile comes whole, so the others come too. */
export declare function wantedBy(interest: Takes): (tile: Tile) => boolean;
/** A short name for an interest, for a store's own notes. */
export declare const markOf: (interest: Interest) => string;
