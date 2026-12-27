/**
 * TypeScript has no way to say "some generic type, whichever it is". This encoding says it: a
 * lambda is an interface whose `Type` mentions `this['In']`, and {@link Kind} fills `In` in.
 *
 * ```ts
 * interface MaybeF extends TypeLambda { readonly Type: Maybe<this['In']> }
 * type Same = Kind<MaybeF, number>; // Maybe<number>
 * ```
 */
export interface TypeLambda {
  /** The argument, filled in by {@link Kind}. */
  readonly In: unknown;
  /** The type made from the argument. */
  readonly Type: unknown;
}

/** The type `F` makes from `A`. */
export type Kind<F extends TypeLambda, A> = (F & { readonly In: A })['Type'];

declare const lambda: unique symbol;

/** A context whose contents can be changed without changing its shape. */
export interface Functor<F extends TypeLambda> {
  /** Never set. It lets the compiler read `F` off an instance, so callers need not write it. */
  readonly [lambda]?: F;
  /** Changes the contents with a function. */
  readonly map: <A, B>(f: (a: A) => B) => (fa: Kind<F, A>) => Kind<F, B>;
}

/** A functor that can hold a plain value, and apply a function it holds to a value it holds. */
export interface Applicative<F extends TypeLambda> extends Functor<F> {
  /** Puts a plain value in the context. */
  readonly pure: <A>(a: A) => Kind<F, A>;
  /** Applies a function in the context to a value in the context. */
  readonly apply: <A>(fa: Kind<F, A>) => <B>(fab: Kind<F, (a: A) => B>) => Kind<F, B>;
}

/** An applicative whose next step may depend on the value the last one gave. */
export interface Monad<F extends TypeLambda> extends Applicative<F> {
  /** Runs a next step that gives its own context, and joins the two contexts. */
  readonly flatMap: <A, B>(f: (a: A) => Kind<F, B>) => (fa: Kind<F, A>) => Kind<F, B>;
}

/** The two operations a monad cannot do without. */
export type MonadCore<F extends TypeLambda> = Pick<Monad<F>, 'pure' | 'flatMap'>;

/** Derives `map` and `apply` from `pure` and `flatMap`: every monad is an applicative functor. */
export const monad = <F extends TypeLambda>({ pure, flatMap }: MonadCore<F>): Monad<F> => {
  const map: Monad<F>['map'] = (f) => flatMap((a) => pure(f(a)));
  return {
    pure,
    flatMap,
    map,
    apply:
      <A>(fa: Kind<F, A>) =>
      <B>(fab: Kind<F, (a: A) => B>): Kind<F, B> =>
        flatMap<(a: A) => B, B>((f) => map(f)(fa))(fab),
  };
};
