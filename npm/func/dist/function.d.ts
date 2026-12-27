/** A function of one argument: the shape everything else here composes. */
export type Fn<A, B> = (a: A) => B;
/** Gives back what it is given. */
export declare const identity: <A>(a: A) => A;
/** A function that ignores its argument and always gives `a`. */
export declare const constant: <A>(a: A) => (() => A);
/** `compose(g, f)` is "g after f": it runs `f` first. */
export declare const compose: <A, B, C>(g: Fn<B, C>, f: Fn<A, B>) => Fn<A, C>;
/** Swaps the order in which a curried function takes its two arguments. */
export declare const flip: <A, B, C>(f: (a: A) => (b: B) => C) => ((b: B) => (a: A) => C);
/** Passes a value through functions, left to right: `pipe(a, f, g)` is `g(f(a))`. */
export declare function pipe<A>(a: A): A;
/** Passes a value through one function, left to right. */
export declare function pipe<A, B>(a: A, ab: Fn<A, B>): B;
/** Passes a value through two functions, left to right. */
export declare function pipe<A, B, C>(a: A, ab: Fn<A, B>, bc: Fn<B, C>): C;
/** Passes a value through three functions, left to right. */
export declare function pipe<A, B, C, D>(a: A, ab: Fn<A, B>, bc: Fn<B, C>, cd: Fn<C, D>): D;
/** Passes a value through four functions, left to right. */
export declare function pipe<A, B, C, D, E>(a: A, ab: Fn<A, B>, bc: Fn<B, C>, cd: Fn<C, D>, de: Fn<D, E>): E;
/** Passes a value through five functions, left to right. */
export declare function pipe<A, B, C, D, E, F>(a: A, ab: Fn<A, B>, bc: Fn<B, C>, cd: Fn<C, D>, de: Fn<D, E>, ef: Fn<E, F>): F;
/** Passes a value through six functions, left to right. */
export declare function pipe<A, B, C, D, E, F, G>(a: A, ab: Fn<A, B>, bc: Fn<B, C>, cd: Fn<C, D>, de: Fn<D, E>, ef: Fn<E, F>, fg: Fn<F, G>): G;
/** `pipe` without the value: builds the function that runs its arguments left to right. */
export declare function flow<A, B>(ab: Fn<A, B>): Fn<A, B>;
/** Joins two functions, left to right. */
export declare function flow<A, B, C>(ab: Fn<A, B>, bc: Fn<B, C>): Fn<A, C>;
/** Joins three functions, left to right. */
export declare function flow<A, B, C, D>(ab: Fn<A, B>, bc: Fn<B, C>, cd: Fn<C, D>): Fn<A, D>;
/** Joins four functions, left to right. */
export declare function flow<A, B, C, D, E>(ab: Fn<A, B>, bc: Fn<B, C>, cd: Fn<C, D>, de: Fn<D, E>): Fn<A, E>;
