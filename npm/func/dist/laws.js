import { compose, identity } from './function.js';
import { equals } from './equal.js';
/** Compares two sides of a law: nothing when they agree, a {@link Violation} when they do not. */
export const check = (law, inputs, left, right, same = equals) => (same(left, right) ? [] : [{ law, inputs, left, right }]);
/**
 * Tries every triple of samples, so ten samples are a thousand checks. An empty answer means no
 * sample broke the law, which is evidence and not a proof.
 */
export const semigroup = (S, samples, same = equals) => samples.flatMap((a) => samples.flatMap((b) => samples.flatMap((c) => check('associativity', [a, b, c], S.combine(S.combine(a, b), c), S.combine(a, S.combine(b, c)), same))));
/** The laws of a semigroup, and that `empty` changes nothing on either side. */
export const monoid = (M, samples, same = equals) => [
    ...semigroup(M, samples, same),
    ...samples.flatMap((a) => [
        ...check('left identity', [a], M.combine(M.empty, a), a, same),
        ...check('right identity', [a], M.combine(a, M.empty), a, same),
    ]),
];
/** The laws of a monoid, and that every sample combined with its inverse is `empty`. */
export const group = (G, samples, same = equals) => [
    ...monoid(G, samples, same),
    ...samples.flatMap((a) => [
        ...check('left inverse', [a], G.combine(G.inverse(a), a), G.empty, same),
        ...check('right inverse', [a], G.combine(a, G.inverse(a)), G.empty, same),
    ]),
];
/** Mapping nothing changes nothing, and mapping twice is mapping once with both functions. */
export const functor = (F, samples, f, g, same = equals) => samples.flatMap((fa) => [
    ...check('identity', [fa], F.map(identity)(fa), fa, same),
    ...check('composition', [fa], F.map(compose(g, f))(fa), F.map(g)(F.map(f)(fa)), same),
]);
/** The laws of a functor, and that `apply` and `pure` agree with calling plain functions. */
export const applicative = (F, samples, a, f, g, same = equals) => {
    const ff = F.pure(f);
    const fg = F.pure(g);
    const composed = F.pure((g2) => (f2) => compose(g2, f2));
    return [
        ...functor(F, samples, f, g, same),
        ...check('homomorphism', [a], F.apply(F.pure(a))(ff), F.pure(f(a)), same),
        ...check('interchange', [a], F.apply(F.pure(a))(ff), F.apply(ff)(F.pure((h) => h(a))), same),
        ...samples.flatMap((fa) => [
            ...check('apply identity', [fa], F.apply(fa)(F.pure(identity)), fa, same),
            ...check('apply composition', [fa], F.apply(fa)(F.apply(ff)(F.apply(fg)(composed))), F.apply(F.apply(fa)(ff))(fg), same),
        ]),
    ];
};
/** `pure` adds nothing on either side of `flatMap`, and grouping the steps does not matter. */
export const monad = (F, samples, a, f, g, same = equals) => [
    ...check('left identity', [a], F.flatMap(f)(F.pure(a)), f(a), same),
    ...samples.flatMap((fa) => [
        ...check('right identity', [fa], F.flatMap(F.pure)(fa), fa, same),
        ...check('associativity', [fa], F.flatMap(g)(F.flatMap(f)(fa)), F.flatMap((x) => F.flatMap(g)(f(x)))(fa), same),
    ]),
];
