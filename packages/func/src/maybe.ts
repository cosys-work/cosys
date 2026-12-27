import type { Monad, TypeLambda } from './kind.ts';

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
export const just = <A>(value: A): Maybe<A> => ({ type: 'just', value });

/** No value. */
export const nothing: Maybe<never> = { type: 'nothing' };

/** Whether there is a value. */
export const isJust = <A>(ma: Maybe<A>): ma is Just<A> => ma.type === 'just';

/** Whether there is none. */
export const isNothing = <A>(ma: Maybe<A>): ma is Nothing => ma.type === 'nothing';

/** `null` and `undefined` become nothing. `0`, `''` and `false` are values, and are kept. */
export const fromNullable = <A>(a: A): Maybe<NonNullable<A>> =>
  a === null || a === undefined ? nothing : just(a as NonNullable<A>);

/** Keeps `a` if it passes the check. */
export const fromPredicate =
  <A>(check: (a: A) => boolean): ((a: A) => Maybe<A>) =>
  (a) =>
    check(a) ? just(a) : nothing;

/** Leaves the context: one function for each case. */
export const match =
  <A, B, C>(cases: {
    readonly just: (a: A) => B;
    readonly nothing: () => C;
  }): ((ma: Maybe<A>) => B | C) =>
  (ma) =>
    ma.type === 'just' ? cases.just(ma.value) : cases.nothing();

/** Changes the value, if there is one. */
export const map =
  <A, B>(f: (a: A) => B): ((ma: Maybe<A>) => Maybe<B>) =>
  (ma) =>
    ma.type === 'just' ? just(f(ma.value)) : nothing;

/** Runs a next step that may itself find nothing. */
export const flatMap =
  <A, B>(f: (a: A) => Maybe<B>): ((ma: Maybe<A>) => Maybe<B>) =>
  (ma) =>
    ma.type === 'just' ? f(ma.value) : nothing;

/** Applies a function that may be missing to a value that may be missing. */
export const apply =
  <A>(ma: Maybe<A>): (<B>(mf: Maybe<(a: A) => B>) => Maybe<B>) =>
  (mf) =>
    mf.type === 'just' ? map(mf.value)(ma) : nothing;

/** Keeps the value only if it passes the check. */
export const filter =
  <A>(check: (a: A) => boolean): ((ma: Maybe<A>) => Maybe<A>) =>
  (ma) =>
    ma.type === 'just' && check(ma.value) ? ma : nothing;

/** The value, or a fallback worked out only when it is needed. */
export const getOrElse =
  <B>(fallback: () => B): (<A>(ma: Maybe<A>) => A | B) =>
  (ma) =>
    ma.type === 'just' ? ma.value : fallback();

/** This one if it holds a value, else the other. */
export const orElse =
  <B>(other: () => Maybe<B>): (<A>(ma: Maybe<A>) => Maybe<A | B>) =>
  (ma) =>
    ma.type === 'just' ? ma : other();

/** Every value, if none is missing. */
export const all = <A>(items: Iterable<Maybe<A>>): Maybe<readonly A[]> => {
  const values: A[] = [];
  for (const item of items) {
    if (item.type === 'nothing') return nothing;
    values.push(item.value);
  }
  return just(values);
};

/** The monad of values that may be missing. */
export const monad: Monad<MaybeF> = { pure: just, map, apply, flatMap };
