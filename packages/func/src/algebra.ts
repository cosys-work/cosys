import { identity as same } from './function.ts';

/** A type and a way to combine two of it into one. Nothing more is promised. */
export interface Magma<A> {
  /** Makes one value from two. */
  readonly combine: (a: A, b: A) => A;
}

/** A magma where grouping does not matter: `(a + b) + c` is `a + (b + c)`. */
export interface Semigroup<A> extends Magma<A> {
  /** A mark that the author claims associativity. */
  readonly associative: true;
}

/** A semigroup with an `empty` that changes nothing when combined. */
export interface Monoid<A> extends Semigroup<A> {
  /** The value that changes nothing. */
  readonly empty: A;
}

/** A monoid where every value has an inverse that takes it back to `empty`. */
export interface Group<A> extends Monoid<A> {
  /** The value that takes `a` back to `empty`. */
  readonly inverse: (a: A) => A;
}

/** Claims that `combine` is associative. `Laws.semigroup` tests the claim. */
export const semigroup = <A>(combine: (a: A, b: A) => A): Semigroup<A> => ({
  associative: true,
  combine,
});

/** Claims that `combine` is associative and that `empty` changes nothing. `Laws.monoid` tests both. */
export const monoid = <A>(empty: A, combine: (a: A, b: A) => A): Monoid<A> => ({
  ...semigroup(combine),
  empty,
});

/** A monoid with a way back from every value. `Laws.group` tests that `inverse` is one. */
export const group = <A>(empty: A, combine: (a: A, b: A) => A, inverse: (a: A) => A): Group<A> => ({
  ...monoid(empty, combine),
  inverse,
});

/** Numbers under addition. Exact for whole numbers; decimals round, as they do everywhere. */
export const sum: Group<number> = group(
  0,
  (a, b) => a + b,
  (a) => 0 - a,
);

/** Numbers under multiplication. A monoid and not a group, because zero has no inverse. */
export const product: Monoid<number> = monoid(1, (a, b) => a * b);

/** The larger of two numbers. Its empty is `-Infinity`, which any number beats. */
export const max: Monoid<number> = monoid(-Infinity, (a, b) => Math.max(a, b));

/** The smaller of two numbers. Its empty is `Infinity`. */
export const min: Monoid<number> = monoid(Infinity, (a, b) => Math.min(a, b));

/** True when every one is. */
export const every: Monoid<boolean> = monoid<boolean>(true, (a, b) => a && b);

/** True when at least one is. */
export const some: Monoid<boolean> = monoid<boolean>(false, (a, b) => a || b);

/** Strings, joined end to end. */
export const text: Monoid<string> = monoid('', (a, b) => a + b);

/** Lists, joined end to end. */
export const list = <A>(): Monoid<readonly A[]> => monoid<readonly A[]>([], (a, b) => [...a, ...b]);

/** Functions from a type to itself, run left to right. */
export const endo = <A>(): Monoid<(a: A) => A> =>
  monoid<(a: A) => A>(same, (f, g) => (a) => g(f(a)));

/** Whole numbers on a clock face of `size` hours. */
export const modulo = (size: number): Group<number> => {
  if (!Number.isInteger(size) || size < 1)
    throw new RangeError('modulo: size must be a whole number of 1 or more');
  const wrap = (n: number): number => ((n % size) + size) % size;
  return group(
    0,
    (a, b) => wrap(a + b),
    (a) => wrap(0 - a),
  );
};

/** Combines records field by field, given a monoid for each field. */
export const struct = <A extends object>(fields: {
  readonly [K in keyof A]: Monoid<A[K]>;
}): Monoid<A> => {
  const keys = Object.keys(fields) as (keyof A)[];
  const build = (value: <K extends keyof A>(key: K) => A[K]): A =>
    Object.fromEntries(keys.map((key) => [key, value(key)])) as A;
  return monoid(
    build((key) => fields[key].empty),
    (a, b) => build((key) => fields[key].combine(a[key], b[key])),
  );
};
