import type { Group, Monoid, Semigroup } from './algebra.js';
import { type Equal } from './equal.js';
import type { Applicative, Functor, Kind, Monad, TypeLambda } from './kind.js';
/** A law that did not hold, with the inputs that broke it and the two sides that should agree. */
export interface Violation {
    /** The name of the law. */
    readonly law: string;
    /** The samples that broke it. */
    readonly inputs: readonly unknown[];
    /** What one side gave. */
    readonly left: unknown;
    /** What the other side gave. */
    readonly right: unknown;
}
/** Compares two sides of a law: nothing when they agree, a {@link Violation} when they do not. */
export declare const check: <A>(law: string, inputs: readonly unknown[], left: A, right: A, same?: Equal<A>) => readonly Violation[];
/**
 * Tries every triple of samples, so ten samples are a thousand checks. An empty answer means no
 * sample broke the law, which is evidence and not a proof.
 */
export declare const semigroup: <A>(S: Semigroup<A>, samples: readonly A[], same?: Equal<A>) => readonly Violation[];
/** The laws of a semigroup, and that `empty` changes nothing on either side. */
export declare const monoid: <A>(M: Monoid<A>, samples: readonly A[], same?: Equal<A>) => readonly Violation[];
/** The laws of a monoid, and that every sample combined with its inverse is `empty`. */
export declare const group: <A>(G: Group<A>, samples: readonly A[], same?: Equal<A>) => readonly Violation[];
/** Mapping nothing changes nothing, and mapping twice is mapping once with both functions. */
export declare const functor: <F extends TypeLambda, A, B, C>(F: Functor<F>, samples: readonly Kind<F, A>[], f: (a: A) => B, g: (b: B) => C, same?: Equal<unknown>) => readonly Violation[];
/** The laws of a functor, and that `apply` and `pure` agree with calling plain functions. */
export declare const applicative: <F extends TypeLambda, A, B, C>(F: Applicative<F>, samples: readonly Kind<F, A>[], a: NoInfer<A>, f: (a: A) => B, g: (b: B) => C, same?: Equal<unknown>) => readonly Violation[];
/** `pure` adds nothing on either side of `flatMap`, and grouping the steps does not matter. */
export declare const monad: <F extends TypeLambda, A, B, C>(F: Monad<F>, samples: readonly Kind<F, A>[], a: NoInfer<A>, f: (a: A) => Kind<F, B>, g: (b: B) => Kind<F, C>, same?: Equal<unknown>) => readonly Violation[];
