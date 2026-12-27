/** A function of one argument: the shape everything else here composes. */
export type Fn<A, B> = (a: A) => B;

/** Gives back what it is given. */
export const identity = <A>(a: A): A => a;

/** A function that ignores its argument and always gives `a`. */
export const constant =
  <A>(a: A): (() => A) =>
  () =>
    a;

/** `compose(g, f)` is "g after f": it runs `f` first. */
export const compose =
  <A, B, C>(g: Fn<B, C>, f: Fn<A, B>): Fn<A, C> =>
  (a) =>
    g(f(a));

/** Swaps the order in which a curried function takes its two arguments. */
export const flip =
  <A, B, C>(f: (a: A) => (b: B) => C): ((b: B) => (a: A) => C) =>
  (b) =>
  (a) =>
    f(a)(b);

/** Passes a value through functions, left to right: `pipe(a, f, g)` is `g(f(a))`. */
export function pipe<A>(a: A): A;
/** Passes a value through one function, left to right. */
export function pipe<A, B>(a: A, ab: Fn<A, B>): B;
/** Passes a value through two functions, left to right. */
export function pipe<A, B, C>(a: A, ab: Fn<A, B>, bc: Fn<B, C>): C;
/** Passes a value through three functions, left to right. */
export function pipe<A, B, C, D>(a: A, ab: Fn<A, B>, bc: Fn<B, C>, cd: Fn<C, D>): D;
/** Passes a value through four functions, left to right. */
export function pipe<A, B, C, D, E>(
  a: A,
  ab: Fn<A, B>,
  bc: Fn<B, C>,
  cd: Fn<C, D>,
  de: Fn<D, E>,
): E;
/** Passes a value through five functions, left to right. */
export function pipe<A, B, C, D, E, F>(
  a: A,
  ab: Fn<A, B>,
  bc: Fn<B, C>,
  cd: Fn<C, D>,
  de: Fn<D, E>,
  ef: Fn<E, F>,
): F;
/** Passes a value through six functions, left to right. */
export function pipe<A, B, C, D, E, F, G>(
  a: A,
  ab: Fn<A, B>,
  bc: Fn<B, C>,
  cd: Fn<C, D>,
  de: Fn<D, E>,
  ef: Fn<E, F>,
  fg: Fn<F, G>,
): G;
export function pipe(a: unknown, ...fs: readonly Fn<unknown, unknown>[]): unknown {
  return fs.reduce((value, f) => f(value), a);
}

/** `pipe` without the value: builds the function that runs its arguments left to right. */
export function flow<A, B>(ab: Fn<A, B>): Fn<A, B>;
/** Joins two functions, left to right. */
export function flow<A, B, C>(ab: Fn<A, B>, bc: Fn<B, C>): Fn<A, C>;
/** Joins three functions, left to right. */
export function flow<A, B, C, D>(ab: Fn<A, B>, bc: Fn<B, C>, cd: Fn<C, D>): Fn<A, D>;
/** Joins four functions, left to right. */
export function flow<A, B, C, D, E>(
  ab: Fn<A, B>,
  bc: Fn<B, C>,
  cd: Fn<C, D>,
  de: Fn<D, E>,
): Fn<A, E>;
export function flow(...fs: readonly Fn<never, unknown>[]): Fn<unknown, unknown> {
  return (a) => fs.reduce<unknown>((value, f) => f(value as never), a);
}
