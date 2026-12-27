import type { Monad, TypeLambda } from './kind.js';
/** There is a value. */
export interface Just<A> {
    /** The name of the case. */
    readonly type: 'just';
    /** The value. */
    readonly value: A;
}
/** There is none. */
export interface Nothing {
    /** The name of the case. */
    readonly type: 'nothing';
}
/** A value that may be absent, where the type makes the reader deal with absence. */
export type Maybe<A> = Just<A> | Nothing;
/** {@link Maybe} as a type lambda. */
export interface MaybeF extends TypeLambda {
    /** A {@link Maybe} of the argument. */
    readonly Type: Maybe<this['In']>;
}
/** A value that is there. */
export declare const just: <A>(value: A) => Maybe<A>;
/** No value. */
export declare const nothing: Maybe<never>;
/** Whether there is a value. */
export declare const isJust: <A>(ma: Maybe<A>) => ma is Just<A>;
/** Whether there is none. */
export declare const isNothing: <A>(ma: Maybe<A>) => ma is Nothing;
/** `null` and `undefined` become nothing. `0`, `''` and `false` are values, and are kept. */
export declare const fromNullable: <A>(a: A) => Maybe<NonNullable<A>>;
/** Keeps `a` if it passes the check. */
export declare const fromPredicate: <A>(check: (a: A) => boolean) => ((a: A) => Maybe<A>);
/** Leaves the context: one function for each case. */
export declare const match: <A, B, C>(cases: {
    readonly just: (a: A) => B;
    readonly nothing: () => C;
}) => ((ma: Maybe<A>) => B | C);
/** Changes the value, if there is one. */
export declare const map: <A, B>(f: (a: A) => B) => ((ma: Maybe<A>) => Maybe<B>);
/** Runs a next step that may itself find nothing. */
export declare const flatMap: <A, B>(f: (a: A) => Maybe<B>) => ((ma: Maybe<A>) => Maybe<B>);
/** Applies a function that may be missing to a value that may be missing. */
export declare const apply: <A>(ma: Maybe<A>) => (<B>(mf: Maybe<(a: A) => B>) => Maybe<B>);
/** Keeps the value only if it passes the check. */
export declare const filter: <A>(check: (a: A) => boolean) => ((ma: Maybe<A>) => Maybe<A>);
/** The value, or a fallback worked out only when it is needed. */
export declare const getOrElse: <B>(fallback: () => B) => (<A>(ma: Maybe<A>) => A | B);
/** This one if it holds a value, else the other. */
export declare const orElse: <B>(other: () => Maybe<B>) => (<A>(ma: Maybe<A>) => Maybe<A | B>);
/** Every value, if none is missing. */
export declare const all: <A>(items: Iterable<Maybe<A>>) => Maybe<readonly A[]>;
/** The monad of values that may be missing. */
export declare const monad: Monad<MaybeF>;
