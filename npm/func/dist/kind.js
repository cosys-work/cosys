/** Derives `map` and `apply` from `pure` and `flatMap`: every monad is an applicative functor. */
export const monad = ({ pure, flatMap }) => {
    const map = (f) => flatMap((a) => pure(f(a)));
    return {
        pure,
        flatMap,
        map,
        apply: (fa) => (fab) => flatMap((f) => map(f)(fa))(fab),
    };
};
