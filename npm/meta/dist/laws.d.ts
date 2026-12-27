/**
 * The law kit: a spec is a law with its quantifiers written down (risav.dev/specs-as-laws), and a
 * law is checked by seeded property tests. `forAll(gen, law, { seed, runs })` draws from a seeded
 * Mulberry32 generator, so a failure replays from its seed, and shrinks an array input to the
 * smallest prefix-free subset that still fails.
 *
 * Generators draw from small sets so ties, duplicates and races come up often.
 *
 * The laws here are the ones ADR-41 and ADR-37 §15 name: merges are joins, folds ignore order and
 * duplicates, the log only grows, a sealed version stays live, translations commute with views, and
 * every door gives the same answer.
 *
 * @module
 */
import type { Merge } from './archetype.js';
import type { Rec } from './macer.js';
import { PenLog } from './log.js';
import { type Model, type View } from './model.js';
import { type Condenser } from './cond.js';
import { type Translation } from './nat.js';
/** Mulberry32: a small, seeded 32-bit generator. */
export declare function mulberry32(seed: number): () => number;
/** A generator: draws a value from a seeded source of numbers in [0, 1). */
export type Gen<T> = (rand: () => number) => T;
/** Small generators to build a law's inputs from. */
export declare const gen: {
    int: (lo: number, hi: number) => Gen<number>;
    pick: <T>(xs: readonly T[]) => Gen<T>;
    array: <T>(g: Gen<T>, max: number) => Gen<T[]>;
    tuple: <A, B>(ga: Gen<A>, gb: Gen<B>) => Gen<[A, B]>;
    /** A permutation of `xs`, with some elements repeated, as a network delivers them. */
    deliveries: <T>(xs: readonly T[]) => Gen<T[]>;
};
/** How a law is run: the seed and the number of runs. */
export interface Options {
    readonly seed?: number;
    readonly runs?: number;
}
/** Thrown when a law fails: the law, the seed and run to replay it, and the smallest failing input found. */
export declare class LawFailure extends Error {
    readonly law: string;
    readonly seed: number;
    readonly run: number;
    readonly counterexample: unknown;
    readonly name = "LawFailure";
    constructor(law: string, seed: number, run: number, counterexample: unknown);
}
/**
 * Checks `law` on `runs` inputs drawn from `g` with `seed`. Throws `LawFailure` with the smallest
 * failing input found. Returns the number of runs on success.
 */
export declare function forAll<T>(name: string, g: Gen<T>, law: (x: T) => boolean, options?: Options): number;
/** A merge is what it claims: associative always; commutative and idempotent when it says so. */
export declare function mergeLaws<T>(name: string, m: Merge<T>, g: Gen<T>, options?: Options): void;
/**
 * Order and duplicates do not matter (`fold_perm`, `fold_dup`; `recv_fold`): reading the records of
 * a log in any delivery order, with repeats, reaches the state of reading the log once. Holds for a
 * monotone model that ignores a record it already read; the kit checks the claim.
 */
export declare function orderFree<S, B>(m: Model<S, B>, logs: Gen<PenLog<B>>, options?: Options): void;
/** Pen only (ADR-37 §15, T1): every append and merge keeps every record the log held. */
export declare function penLaw<B>(logs: Gen<PenLog<B>>, records: Gen<Rec<B>[]>, options?: Options): void;
/** A view is monotone along log growth: a bigger log never takes an answer back. */
export declare function monotoneView<T, B>(v: View<T, B>, leq: (a: T, b: T) => boolean, logs: Gen<PenLog<B>>, options?: Options): void;
/** A translation commutes with a pair of views on every log (ADR-41 §5). */
export declare function naturality<A, B, X, Y>(t: Translation<A, B>, before: View<X, A>, after: View<Y, B>, mapAnswer: (x: X) => Y, logs: Gen<PenLog<A>>, options?: Options): void;
/**
 * A co-signed translation is a well-behaved lens on logs (ADR-37 §12, L2): GetPut on every log, and
 * PutGet on every view read from a log, put over any other log.
 */
export declare function lensLaws<A, B>(t: Translation<A, B>, logs: Gen<PenLog<A>>, options?: Options): void;
/** A read-only translation keeps records apart: distinct records stay distinct once translated. */
export declare function injectiveLaw<A, B>(t: Translation<A, B>, logs: Gen<PenLog<A>>, options?: Options): void;
/**
 * A condenser is what its merge claims (MA's COND): the merge laws hold; unless it waits for a seal,
 * any delivery order with repeats gives the log's answer; and any split of the log, condensed apart
 * and combined, gives it too.
 */
export declare function condenserLaws<A, B>(c: Condenser<A, B>, values: Gen<A>, logs: Gen<PenLog<B>>, options?: Options): void;
/**
 * Doors (ADR-36): every entry point gives the same answer for the same input. `doors` maps a door's
 * name to its function; the first is the reference.
 */
export declare function doors<I, O>(name: string, entries: Readonly<Record<string, (input: I) => O>>, inputs: Gen<I>, options?: Options & {
    readonly equals?: (a: O, b: O) => boolean;
}): void;
