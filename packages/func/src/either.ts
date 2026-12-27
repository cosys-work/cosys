import type { Monad, TypeLambda } from './kind.ts';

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
export const left = <L>(value: L): Either<L, never> => ({ type: 'left', left: value });

/** Puts a value on the right. */
export const right = <R>(value: R): Either<never, R> => ({ type: 'right', right: value });

/** Whether the value is on the left. */
export const isLeft = <L, R>(e: Either<L, R>): e is Left<L> => e.type === 'left';

/** Whether the value is on the right. */
export const isRight = <L, R>(e: Either<L, R>): e is Right<R> => e.type === 'right';

/** Leaves the context: one function for each side. */
export const match =
  <L, R, B, C>(cases: {
    readonly left: (l: L) => B;
    readonly right: (r: R) => C;
  }): ((e: Either<L, R>) => B | C) =>
  (e) =>
    e.type === 'left' ? cases.left(e.left) : cases.right(e.right);

/** Changes a right value and leaves a left one alone. */
export const map =
  <R, S>(f: (r: R) => S): (<L>(e: Either<L, R>) => Either<L, S>) =>
  (e) =>
    e.type === 'right' ? right(f(e.right)) : e;

/** Changes a left value and leaves a right one alone. */
export const mapLeft =
  <L, M>(f: (l: L) => M): (<R>(e: Either<L, R>) => Either<M, R>) =>
  (e) =>
    e.type === 'left' ? left(f(e.left)) : e;

/** Runs a next step on a right value. A left one skips it. */
export const flatMap =
  <R, M, S>(f: (r: R) => Either<M, S>): (<L>(e: Either<L, R>) => Either<L | M, S>) =>
  (e) =>
    e.type === 'right' ? f(e.right) : e;

/** Applies a function on the right to a value on the right. When both are left, the function's is kept. */
export const apply =
  <L, R>(e: Either<L, R>): (<M, S>(ef: Either<M, (r: R) => S>) => Either<L | M, S>) =>
  (ef) =>
    ef.type === 'right' ? map(ef.right)(e) : ef;

/** Turns left into right and right into left. */
export const swap = <L, R>(e: Either<L, R>): Either<R, L> =>
  e.type === 'left' ? right(e.left) : left(e.right);

/** The monad of either, for a fixed left side. */
export const monad = <L>(): Monad<EitherF<L>> => ({ pure: right, map, apply, flatMap });
