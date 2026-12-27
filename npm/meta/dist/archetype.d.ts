/**
 * The archetype fixes the merge rule (ADR-37 §3), which is the effect theory's equations
 * (ADR-41 §3): this module gives each archetype's merge as a value with the equations it claims, so
 * a law test can check the claim and a reader can see when a step needs a seal.
 *
 * @module
 */
import type { Archetype } from './macer.js';
/** A way to combine values, with the equations it claims. */
export interface Merge<T> {
    readonly empty: T;
    readonly combine: (a: T, b: T) => T;
    /** Claims `combine(a, b) = combine(b, a)`. */
    readonly commutative: boolean;
    /** Claims `combine(a, a) = a`. */
    readonly idempotent: boolean;
    /** Equality of values, for the law tests. Defaults to structural JSON equality. */
    readonly equals?: (a: T, b: T) => boolean;
}
/** A join: commutative, associative, idempotent. Applies in any order, any number of times. */
export declare const isJoin: <T>(m: Merge<T>) => boolean;
/** Algebraic: set union, a join. */
export declare const unionMerge: <T>() => Merge<ReadonlySet<T>>;
/** Algebraic: the maximum of numbers, a join. */
export declare const maxMerge: Merge<number>;
/**
 * Monoidal: a sum. Commutative and associative but not idempotent, so it is applied to a set of
 * records (each counted once by id), never to a stream of deliveries.
 */
export declare const sumMerge: Merge<number>;
/**
 * Ephemeral and the version views: the latest by stamp, ties to the higher id. A join on
 * `(stamp, id)` pairs.
 */
export interface Stamped<T> {
    readonly stamp: number;
    readonly id: string;
    readonly value: T;
}
/** The merge that keeps the latest by stamp, ties to the higher id. */
export declare const latestMerge: <T>() => Merge<Stamped<T> | null>;
/** What the archetype says about merging and seals (ADR-37 §3), as data. */
export interface ArchetypeRule {
    readonly merges: string;
    /** When a step on a concept of this archetype waits for a seal. */
    readonly sealWhen: string;
    /** Whether merging alone, with no further declaration, is coordination-free. */
    readonly coordinationFree: boolean;
}
/** Each archetype's rule for merging and seals (ADR-37 §3). */
export declare const ARCHETYPE_RULES: Readonly<Record<Archetype, ArchetypeRule>>;
/**
 * Whether a step on this archetype needs a seal, given what the concept declares. A monoidal step
 * with no bound, a categorical step whose competing arrows have an equation, and an algebraic step
 * whose operation is a join all run without one.
 */
export declare function needsSeal(archetype: Archetype, declared?: {
    bound?: boolean;
    competingArrowsAgree?: boolean;
    operationIsJoin?: boolean;
}): boolean;
