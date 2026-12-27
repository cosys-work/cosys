import type { Group, Monoid, Semigroup } from './algebra.ts';
import { compose, identity } from './function.ts';
import { type Equal, equals } from './equal.ts';
import type { Applicative, Functor, Kind, Monad, TypeLambda } from './kind.ts';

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
export const check = <A>(
  law: string,
  inputs: readonly unknown[],
  left: A,
  right: A,
  same: Equal<A> = equals,
): readonly Violation[] => (same(left, right) ? [] : [{ law, inputs, left, right }]);

/**
 * Tries every triple of samples, so ten samples are a thousand checks. An empty answer means no
 * sample broke the law, which is evidence and not a proof.
 */
export const semigroup = <A>(
  S: Semigroup<A>,
  samples: readonly A[],
  same: Equal<A> = equals,
): readonly Violation[] =>
  samples.flatMap((a) =>
    samples.flatMap((b) =>
      samples.flatMap((c) =>
        check(
          'associativity',
          [a, b, c],
          S.combine(S.combine(a, b), c),
          S.combine(a, S.combine(b, c)),
          same,
        ),
      ),
    ),
  );

/** The laws of a semigroup, and that `empty` changes nothing on either side. */
export const monoid = <A>(
  M: Monoid<A>,
  samples: readonly A[],
  same: Equal<A> = equals,
): readonly Violation[] => [
  ...semigroup(M, samples, same),
  ...samples.flatMap((a) => [
    ...check('left identity', [a], M.combine(M.empty, a), a, same),
    ...check('right identity', [a], M.combine(a, M.empty), a, same),
  ]),
];

/** The laws of a monoid, and that every sample combined with its inverse is `empty`. */
export const group = <A>(
  G: Group<A>,
  samples: readonly A[],
  same: Equal<A> = equals,
): readonly Violation[] => [
  ...monoid(G, samples, same),
  ...samples.flatMap((a) => [
    ...check('left inverse', [a], G.combine(G.inverse(a), a), G.empty, same),
    ...check('right inverse', [a], G.combine(a, G.inverse(a)), G.empty, same),
  ]),
];

/** Mapping nothing changes nothing, and mapping twice is mapping once with both functions. */
export const functor = <F extends TypeLambda, A, B, C>(
  F: Functor<F>,
  samples: readonly Kind<F, A>[],
  f: (a: A) => B,
  g: (b: B) => C,
  same: Equal<unknown> = equals,
): readonly Violation[] =>
  samples.flatMap((fa) => [
    ...check<unknown>('identity', [fa], F.map<A, A>(identity)(fa), fa, same),
    ...check<unknown>('composition', [fa], F.map(compose(g, f))(fa), F.map(g)(F.map(f)(fa)), same),
  ]);

/** The laws of a functor, and that `apply` and `pure` agree with calling plain functions. */
export const applicative = <F extends TypeLambda, A, B, C>(
  F: Applicative<F>,
  samples: readonly Kind<F, A>[],
  a: NoInfer<A>,
  f: (a: A) => B,
  g: (b: B) => C,
  same: Equal<unknown> = equals,
): readonly Violation[] => {
  const ff = F.pure(f);
  const fg = F.pure(g);
  const composed = F.pure((g2: (b: B) => C) => (f2: (a: A) => B) => compose(g2, f2));
  return [
    ...functor(F, samples, f, g, same),
    ...check<unknown>('homomorphism', [a], F.apply(F.pure(a))(ff), F.pure(f(a)), same),
    ...check<unknown>(
      'interchange',
      [a],
      F.apply(F.pure(a))(ff),
      F.apply(ff)(F.pure((h: (a: A) => B) => h(a))),
      same,
    ),
    ...samples.flatMap((fa) => [
      ...check<unknown>(
        'apply identity',
        [fa],
        F.apply(fa)(F.pure<(a: A) => A>(identity)),
        fa,
        same,
      ),
      ...check<unknown>(
        'apply composition',
        [fa],
        F.apply(fa)(F.apply(ff)(F.apply(fg)(composed))),
        F.apply(F.apply(fa)(ff))(fg),
        same,
      ),
    ]),
  ];
};

/** `pure` adds nothing on either side of `flatMap`, and grouping the steps does not matter. */
export const monad = <F extends TypeLambda, A, B, C>(
  F: Monad<F>,
  samples: readonly Kind<F, A>[],
  a: NoInfer<A>,
  f: (a: A) => Kind<F, B>,
  g: (b: B) => Kind<F, C>,
  same: Equal<unknown> = equals,
): readonly Violation[] => [
  ...check<unknown>('left identity', [a], F.flatMap(f)(F.pure(a)), f(a), same),
  ...samples.flatMap((fa) => [
    ...check<unknown>('right identity', [fa], F.flatMap<A, A>(F.pure)(fa), fa, same),
    ...check<unknown>(
      'associativity',
      [fa],
      F.flatMap(g)(F.flatMap(f)(fa)),
      F.flatMap((x: A) => F.flatMap(g)(f(x)))(fa),
      same,
    ),
  ]),
];
