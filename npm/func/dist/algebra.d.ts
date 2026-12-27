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
export declare const semigroup: <A>(combine: (a: A, b: A) => A) => Semigroup<A>;
/** Claims that `combine` is associative and that `empty` changes nothing. `Laws.monoid` tests both. */
export declare const monoid: <A>(empty: A, combine: (a: A, b: A) => A) => Monoid<A>;
/** A monoid with a way back from every value. `Laws.group` tests that `inverse` is one. */
export declare const group: <A>(empty: A, combine: (a: A, b: A) => A, inverse: (a: A) => A) => Group<A>;
/** Numbers under addition. Exact for whole numbers; decimals round, as they do everywhere. */
export declare const sum: Group<number>;
/** Numbers under multiplication. A monoid and not a group, because zero has no inverse. */
export declare const product: Monoid<number>;
/** The larger of two numbers. Its empty is `-Infinity`, which any number beats. */
export declare const max: Monoid<number>;
/** The smaller of two numbers. Its empty is `Infinity`. */
export declare const min: Monoid<number>;
/** True when every one is. */
export declare const every: Monoid<boolean>;
/** True when at least one is. */
export declare const some: Monoid<boolean>;
/** Strings, joined end to end. */
export declare const text: Monoid<string>;
/** Lists, joined end to end. */
export declare const list: <A>() => Monoid<readonly A[]>;
/** Functions from a type to itself, run left to right. */
export declare const endo: <A>() => Monoid<(a: A) => A>;
/** Whole numbers on a clock face of `size` hours. */
export declare const modulo: (size: number) => Group<number>;
/** Combines records field by field, given a monoid for each field. */
export declare const struct: <A extends object>(fields: { readonly [K in keyof A]: Monoid<A[K]>; }) => Monoid<A>;
