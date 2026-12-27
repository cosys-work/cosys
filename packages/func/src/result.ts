import type { Monad, TypeLambda } from './kind.ts';
import * as Maybe from './maybe.ts';

/** It worked, and gave a value. */
export interface Pass<A> {
  /** The name of the case. */
  readonly type: 'pass';
  /** What the work gave. */
  readonly value: A;
}

/** It did not work, and says why. */
export interface Fail<E> {
  /** The name of the case. */
  readonly type: 'fail';
  /** What went wrong. */
  readonly error: E;
}

/** What came of something that can fail. The error is in the type, so a caller sees it coming. */
export type Result<E, A> = Fail<E> | Pass<A>;

/** {@link Result} as a type lambda, with its error fixed. */
export interface ResultF<E> extends TypeLambda {
  /** A {@link Result} of the argument. */
  readonly Type: Result<E, this['In']>;
}

/** The error type of a result type. */
export type ErrorOf<R> = R extends Fail<infer E> ? E : never;

/** The value type of a result type. */
export type ValueOf<R> = R extends Pass<infer A> ? A : never;

/** A success with this value. */
export const pass = <A>(value: A): Result<never, A> => ({ type: 'pass', value });

/** A failure with this error. */
export const fail = <E>(error: E): Result<E, never> => ({ type: 'fail', error });

/** Whether it worked. */
export const isPass = <E, A>(r: Result<E, A>): r is Pass<A> => r.type === 'pass';

/** Whether it failed. */
export const isFail = <E, A>(r: Result<E, A>): r is Fail<E> => r.type === 'fail';

/** Runs code that may throw. `onThrow` turns what it threw, which could be anything, into an error. */
export const attempt = <E, A>(run: () => A, onThrow: (thrown: unknown) => E): Result<E, A> => {
  try {
    return pass(run());
  } catch (thrown) {
    return fail(onThrow(thrown));
  }
};

/** Passes a value that meets the check. `onFail` makes the error for one that does not. */
export const fromPredicate =
  <A, E>(check: (a: A) => boolean, onFail: (a: A) => E): ((a: A) => Result<E, A>) =>
  (a) =>
    check(a) ? pass(a) : fail(onFail(a));

/** A missing value becomes a failure with the error `onNothing` gives. */
export const fromMaybe =
  <E>(onNothing: () => E): (<A>(ma: Maybe.Maybe<A>) => Result<E, A>) =>
  (ma) =>
    ma.type === 'just' ? pass(ma.value) : fail(onNothing());

/** Drops the error. */
export const toMaybe = <E, A>(r: Result<E, A>): Maybe.Maybe<A> =>
  r.type === 'pass' ? Maybe.just(r.value) : Maybe.nothing;

/** Leaves the context: one function for each case. */
export const match =
  <E, A, B, C>(cases: {
    readonly pass: (a: A) => B;
    readonly fail: (e: E) => C;
  }): ((r: Result<E, A>) => B | C) =>
  (r) =>
    r.type === 'pass' ? cases.pass(r.value) : cases.fail(r.error);

/** Changes the value of a success. */
export const map =
  <A, B>(f: (a: A) => B): (<E>(r: Result<E, A>) => Result<E, B>) =>
  (r) =>
    r.type === 'pass' ? pass(f(r.value)) : r;

/** Changes the error of a failure. */
export const mapFail =
  <E, F>(f: (e: E) => F): (<A>(r: Result<E, A>) => Result<F, A>) =>
  (r) =>
    r.type === 'fail' ? fail(f(r.error)) : r;

/** Runs a next step that may itself fail. The errors of both steps are in the result's type. */
export const flatMap =
  <A, F, B>(f: (a: A) => Result<F, B>): (<E>(r: Result<E, A>) => Result<E | F, B>) =>
  (r) =>
    r.type === 'pass' ? f(r.value) : r;

/** When both fail, the function's failure is the one kept. */
export const apply =
  <E, A>(r: Result<E, A>): (<F, B>(rf: Result<F, (a: A) => B>) => Result<E | F, B>) =>
  (rf) =>
    rf.type === 'pass' ? map(rf.value)(r) : rf;

/** The value, or a fallback made from the error. */
export const getOrElse =
  <E, B>(fallback: (e: E) => B): (<A>(r: Result<E, A>) => A | B) =>
  (r) =>
    r.type === 'pass' ? r.value : fallback(r.error);

/** Tries something else after a failure. */
export const orElse =
  <E, F, B>(other: (e: E) => Result<F, B>): (<A>(r: Result<E, A>) => Result<F, A | B>) =>
  (r) =>
    r.type === 'pass' ? r : other(r.error);

/** For tests, and for the edge of a program, where a failure can only stop it. */
export const getOrThrow = <E, A>(r: Result<E, A>): A => {
  if (r.type === 'pass') return r.value;
  if (r.error instanceof Error) throw r.error;
  throw new Error('the result was a failure', { cause: r.error });
};

/** Every value, or the first failure. */
export const all = <E, A>(items: Iterable<Result<E, A>>): Result<E, readonly A[]> => {
  const values: A[] = [];
  for (const item of items) {
    if (item.type === 'fail') return item;
    values.push(item.value);
  }
  return pass(values);
};

/**
 * Checks a record of results, field by field. It gives the record of values, or every failure at
 * once with the field it belongs to, as a form needs.
 */
export const validate = <const R extends Readonly<Record<string, Result<unknown, unknown>>>>(
  fields: R,
): Result<
  { readonly [K in keyof R]?: ErrorOf<R[K]> },
  { readonly [K in keyof R]: ValueOf<R[K]> }
> => {
  const entries = Object.entries(fields);
  const errors = entries.flatMap(([key, r]) => (r.type === 'fail' ? [[key, r.error]] : []));
  const values = entries.flatMap(([key, r]) => (r.type === 'pass' ? [[key, r.value]] : []));
  return errors.length > 0
    ? fail(Object.fromEntries(errors) as { [K in keyof R]?: ErrorOf<R[K]> })
    : pass(Object.fromEntries(values) as { [K in keyof R]: ValueOf<R[K]> });
};

/** The monad of results, for a fixed error type. */
export const monad = <E>(): Monad<ResultF<E>> => ({ pure: pass, map, apply, flatMap });
