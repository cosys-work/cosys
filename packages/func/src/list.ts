import type { Monoid } from './algebra.ts';
import type { Applicative, Kind, Monad, TypeLambda } from './kind.ts';
import { type Maybe, just, nothing } from './maybe.ts';

/** A list is a plain array nobody may write to. Every function here gives a new one. */
export type List<A> = readonly A[];

/** {@link List} as a type lambda. */
export interface ListF extends TypeLambda {
  /** A {@link List} of the argument. */
  readonly Type: List<this['In']>;
}

/** A list of the arguments. */
export const of = <A>(...items: readonly A[]): List<A> => items;

/** The list with nothing in it. */
export const empty: List<never> = [];

/** The whole numbers from `start` up to, but not including, `end`. */
export const range = (start: number, end: number): List<number> =>
  Array.from({ length: Math.max(0, Math.ceil(end - start)) }, (_, i) => start + i);

/** The item at an index, counting from the end when it is negative. */
export const at =
  (index: number): (<A>(items: List<A>) => Maybe<A>) =>
  <A>(items: List<A>) => {
    const i = index < 0 ? items.length + index : index;
    return Number.isInteger(i) && i >= 0 && i < items.length ? just(items[i] as A) : nothing;
  };

/** The first item, if there is one. */
export const head: <A>(items: List<A>) => Maybe<A> = at(0);

/** The last item, if there is one. */
export const last: <A>(items: List<A>) => Maybe<A> = at(-1);

/** The first item that passes the check. */
export const find =
  <A>(check: (a: A) => boolean): ((items: List<A>) => Maybe<A>) =>
  (items) => {
    const i = items.findIndex((a) => check(a));
    return i < 0 ? nothing : just(items[i] as A);
  };

/** Changes every item. */
export const map =
  <A, B>(f: (a: A) => B): ((items: List<A>) => List<B>) =>
  (items) =>
    items.map((a) => f(a));

/** Turns each item into a list, and joins the lists. */
export const flatMap =
  <A, B>(f: (a: A) => List<B>): ((items: List<A>) => List<B>) =>
  (items) =>
    items.flatMap((a) => f(a));

/** Every function with every item, function by function. */
export const apply =
  <A>(items: List<A>): (<B>(fs: List<(a: A) => B>) => List<B>) =>
  (fs) =>
    fs.flatMap((f) => items.map((a) => f(a)));

/** Keeps the items that pass the check. */
export const filter =
  <A>(check: (a: A) => boolean): ((items: List<A>) => List<A>) =>
  (items) =>
    items.filter((a) => check(a));

/** Maps, and keeps only what was found. */
export const filterMap =
  <A, B>(f: (a: A) => Maybe<B>): ((items: List<A>) => List<B>) =>
  (items) =>
    items.flatMap((a) => {
      const found = f(a);
      return found.type === 'just' ? [found.value] : [];
    });

/** Folds from the left: `reduce(z, f)([a, b])` is `f(f(z, a), b)`. */
export const reduce =
  <A, B>(start: B, f: (total: B, a: A) => B): ((items: List<A>) => B) =>
  (items) =>
    items.reduce((total, a) => f(total, a), start);

/** Combines a list with a monoid. An empty list gives the monoid's `empty`. */
export const fold =
  <A>(monoid: Monoid<A>): ((items: List<A>) => A) =>
  (items) =>
    reduce(monoid.empty, monoid.combine)(items);

/** Turns each item into something that combines, and combines them, in one pass. */
export const foldMap =
  <A, B>(monoid: Monoid<B>, f: (a: A) => B): ((items: List<A>) => B) =>
  (items) =>
    reduce(monoid.empty, (total: B, a: A) => monoid.combine(total, f(a)))(items);

/** `[those that pass, those that do not]`. */
export const partition =
  <A>(check: (a: A) => boolean): ((items: List<A>) => readonly [List<A>, List<A>]) =>
  (items) => {
    const yes: A[] = [];
    const no: A[] = [];
    for (const a of items) (check(a) ? yes : no).push(a);
    return [yes, no];
  };

/** Groups by a key, with keys in the order they first appear. */
export const groupBy =
  <A, K>(key: (a: A) => K): ((items: List<A>) => ReadonlyMap<K, List<A>>) =>
  (items) => {
    const groups = new Map<K, A[]>();
    for (const a of items) {
      const k = key(a);
      const group = groups.get(k);
      if (group) group.push(a);
      else groups.set(k, [a]);
    }
    return groups;
  };

/** Pairs up two lists, stopping at the end of the shorter. */
export const zip =
  <B>(others: List<B>): (<A>(items: List<A>) => List<readonly [A, B]>) =>
  (items) =>
    items.slice(0, others.length).map((a, i) => [a, others[i] as B] as const);

/** Cuts a list into lists of `size`; the last may be shorter. */
export const chunk =
  (size: number): (<A>(items: List<A>) => List<List<A>>) =>
  (items) => {
    if (!Number.isInteger(size) || size < 1)
      throw new RangeError('chunk: size must be a whole number of 1 or more');
    return range(0, Math.ceil(items.length / size)).map((i) =>
      items.slice(i * size, (i + 1) * size),
    );
  };

/** Sorts by a key. Items with the same key keep their order. */
export const sortBy =
  <A>(key: (a: A) => number | string | bigint): ((items: List<A>) => List<A>) =>
  (items) =>
    items
      .map((a) => [key(a), a] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, a]) => a);

/**
 * Maps with a function that gives its answer in some context, and turns the list of contexts into
 * one context holding a list. With `Maybe.monad` that is "all of them, or nothing".
 */
export const traverse =
  <F extends TypeLambda>(
    F: Applicative<F>,
  ): (<A, B>(f: (a: A) => Kind<F, B>) => (items: List<A>) => Kind<F, List<B>>) =>
  <A, B>(f: (a: A) => Kind<F, B>) =>
  (items: List<A>) => {
    type Chain = readonly [Chain, B] | null;
    const grown = items.reduce<Kind<F, Chain>>(
      (done, a) => F.apply(f(a))(F.map((chain: Chain) => (b: B): Chain => [chain, b])(done)),
      F.pure<Chain>(null),
    );
    return F.map((chain: Chain): List<B> => {
      const out: B[] = [];
      for (let link = chain; link; link = link[0]) out.push(link[1]);
      return out.reverse();
    })(grown);
  };

/** The monad of lists. */
export const monad: Monad<ListF> = { pure: of, map, apply, flatMap };
