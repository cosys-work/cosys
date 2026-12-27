/**
 * **A walk over `entry_refs`, parameterised by a semiring** (ADR-27 §10.2; PLAN M28-7). One
 * traversal answers what several pieces of code answer separately: does an output reach a sign
 * (Boolean), how far is it (min-plus), by how many paths (counting), and from which inputs
 * (why-provenance). Each answer is the semiring sum, over every path from `start` to a node
 * `isTarget` accepts, of the product of the path's edge weights.
 *
 * ADR-23 §6 holds: a walk is a read. This is the TypeScript half, over an incidence list a caller
 * reads from `entry_refs`; the Rust half and SOMA's DataFusion plan come with the SOMA work.
 *
 * @module
 */
/** A semiring: `plus` and `times` with their identities; `equals` decides when a walk has settled. */
export interface Semiring<T> {
    readonly zero: T;
    readonly one: T;
    plus(a: T, b: T): T;
    times(a: T, b: T): T;
    equals(a: T, b: T): boolean;
    /** `x ⊕ x = x`: a walk over it settles once nothing changes, without a hop bound. */
    readonly idempotent: boolean;
}
/** Does it reach: or, and. */
export declare const BOOLEAN: Semiring<boolean>;
/** How far: min, plus. */
export declare const MIN_PLUS: Semiring<number>;
/** How many paths: plus, times. */
export declare const COUNTING: Semiring<number>;
/** A why-provenance value: the alternative sets of inputs that each suffice, kept minimal. */
export type Why = readonly (readonly string[])[];
/** Which inputs: a sum is either set of inputs, a product needs both. */
export declare const WHY: Semiring<Why>;
/** One incidence as the walk reads it: from a row to what it names, in a role. */
export interface Edge {
    readonly from: string;
    readonly to: string;
    readonly role: string;
}
export interface WalkOptions<T> {
    /** The weight of crossing one edge; `one` by default, so a path weighs nothing in particular. */
    readonly weight?: (edge: Edge) => T;
    /** The longest path counted, for a semiring that does not settle on its own. Default 32. */
    readonly maxHops?: number;
}
/**
 * The semiring sum over every path from `start` to a node `isTarget` accepts, of the product of its
 * edges' weights; `start` itself counts as a path of no edges when it is a target.
 *
 * An idempotent semiring runs to a fixed point: each node keeps the sum over the paths found to it
 * so far, and the walk stops when no node's sum changes, which a cycle cannot prevent. Any other
 * (counting) sums the paths hop by hop up to `maxHops`, since around a cycle there are infinitely
 * many.
 */
export declare function walk<T>(semiring: Semiring<T>, edges: readonly Edge[], start: string, isTarget: (node: string) => boolean, options?: WalkOptions<T>): T;
