import type { Monad, TypeLambda } from './kind.js';
/** The left side of an {@link Either}. */
export interface Left<L> {
    /** The name of the case. */
    readonly type: 'left';
    /** The value. */
    readonly left: L;
}
/** The right side of an {@link Either}, the one that mapping changes. */
export interface Right<R> {
    /** The name of the case. */
    readonly type: 'right';
    /** The value. */
    readonly right: R;
}
/**
 * One of two things, neither of them an error. Mapping changes the right side, by convention. When
 * one side means failure, use `Result`, which says so.
 */
export type Either<L, R> = Left<L> | Right<R>;
/** {@link Either} as a type lambda, with its left side fixed. */
export interface EitherF<L> extends TypeLambda {
    /** An {@link Either} of the argument. */
    readonly Type: Either<L, this['In']>;
}
/** Puts a value on the left. */
export declare const left: <L>(value: L) => Either<L, never>;
/** Puts a value on the right. */
export declare const right: <R>(value: R) => Either<never, R>;
/** Whether the value is on the left. */
export declare const isLeft: <L, R>(e: Either<L, R>) => e is Left<L>;
/** Whether the value is on the right. */
export declare const isRight: <L, R>(e: Either<L, R>) => e is Right<R>;
/** Leaves the context: one function for each side. */
export declare const match: <L, R, B, C>(cases: {
    readonly left: (l: L) => B;
    readonly right: (r: R) => C;
}) => ((e: Either<L, R>) => B | C);
/** Changes a right value and leaves a left one alone. */
export declare const map: <R, S>(f: (r: R) => S) => (<L>(e: Either<L, R>) => Either<L, S>);
/** Changes a left value and leaves a right one alone. */
export declare const mapLeft: <L, M>(f: (l: L) => M) => (<R>(e: Either<L, R>) => Either<M, R>);
/** Runs a next step on a right value. A left one skips it. */
export declare const flatMap: <R, M, S>(f: (r: R) => Either<M, S>) => (<L>(e: Either<L, R>) => Either<L | M, S>);
/** Applies a function on the right to a value on the right. When both are left, the function's is kept. */
export declare const apply: <L, R>(e: Either<L, R>) => (<M, S>(ef: Either<M, (r: R) => S>) => Either<L | M, S>);
/** Turns left into right and right into left. */
export declare const swap: <L, R>(e: Either<L, R>) => Either<R, L>;
/** The monad of either, for a fixed left side. */
export declare const monad: <L>() => Monad<EitherF<L>>;
