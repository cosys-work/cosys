import type { Monoid } from './algebra.js';
import type { Applicative, Kind, Monad, TypeLambda } from './kind.js';
import { type Maybe } from './maybe.js';
/** A list is a plain array nobody may write to. Every function here gives a new one. */
export type List<A> = readonly A[];
/** {@link List} as a type lambda. */
export interface ListF extends TypeLambda {
    /** A {@link List} of the argument. */
    readonly Type: List<this['In']>;
}
/** A list of the arguments. */
export declare const of: <A>(...items: readonly A[]) => List<A>;
/** The list with nothing in it. */
export declare const empty: List<never>;
/** The whole numbers from `start` up to, but not including, `end`. */
export declare const range: (start: number, end: number) => List<number>;
/** The item at an index, counting from the end when it is negative. */
export declare const at: (index: number) => (<A>(items: List<A>) => Maybe<A>);
/** The first item, if there is one. */
export declare const head: <A>(items: List<A>) => Maybe<A>;
/** The last item, if there is one. */
export declare const last: <A>(items: List<A>) => Maybe<A>;
/** The first item that passes the check. */
export declare const find: <A>(check: (a: A) => boolean) => ((items: List<A>) => Maybe<A>);
/** Changes every item. */
export declare const map: <A, B>(f: (a: A) => B) => ((items: List<A>) => List<B>);
/** Turns each item into a list, and joins the lists. */
export declare const flatMap: <A, B>(f: (a: A) => List<B>) => ((items: List<A>) => List<B>);
/** Every function with every item, function by function. */
export declare const apply: <A>(items: List<A>) => (<B>(fs: List<(a: A) => B>) => List<B>);
/** Keeps the items that pass the check. */
export declare const filter: <A>(check: (a: A) => boolean) => ((items: List<A>) => List<A>);
/** Maps, and keeps only what was found. */
export declare const filterMap: <A, B>(f: (a: A) => Maybe<B>) => ((items: List<A>) => List<B>);
/** Folds from the left: `reduce(z, f)([a, b])` is `f(f(z, a), b)`. */
export declare const reduce: <A, B>(start: B, f: (total: B, a: A) => B) => ((items: List<A>) => B);
/** Combines a list with a monoid. An empty list gives the monoid's `empty`. */
export declare const fold: <A>(monoid: Monoid<A>) => ((items: List<A>) => A);
/** Turns each item into something that combines, and combines them, in one pass. */
export declare const foldMap: <A, B>(monoid: Monoid<B>, f: (a: A) => B) => ((items: List<A>) => B);
/** `[those that pass, those that do not]`. */
export declare const partition: <A>(check: (a: A) => boolean) => ((items: List<A>) => readonly [List<A>, List<A>]);
/** Groups by a key, with keys in the order they first appear. */
export declare const groupBy: <A, K>(key: (a: A) => K) => ((items: List<A>) => ReadonlyMap<K, List<A>>);
/** Pairs up two lists, stopping at the end of the shorter. */
export declare const zip: <B>(others: List<B>) => (<A>(items: List<A>) => List<readonly [A, B]>);
/** Cuts a list into lists of `size`; the last may be shorter. */
export declare const chunk: (size: number) => (<A>(items: List<A>) => List<List<A>>);
/** Sorts by a key. Items with the same key keep their order. */
export declare const sortBy: <A>(key: (a: A) => number | string | bigint) => ((items: List<A>) => List<A>);
/**
 * Maps with a function that gives its answer in some context, and turns the list of contexts into
 * one context holding a list. With `Maybe.monad` that is "all of them, or nothing".
 */
export declare const traverse: <F extends TypeLambda>(F: Applicative<F>) => (<A, B>(f: (a: A) => Kind<F, B>) => (items: List<A>) => Kind<F, List<B>>);
/** The monad of lists. */
export declare const monad: Monad<ListF>;
