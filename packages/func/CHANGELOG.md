# Changelog

## 0.6.2

- The first release npm accepts from the public repository's workflow itself, with no stored token. No
  change in code.

## 0.6.1

- No change here: the `@cosys` packages are released together.

## 0.6.0

- No change here: the `@cosys` packages are released together.

## 0.5.1

- The npm package has compiled JavaScript, so plain Node.js runs it. The API is the same.

## 0.5.0

- No change here: the `@cosys` packages are released together.

## 0.4.2

- The README lists all the `@cosys` packages. No code changed.

## 0.4.1 (2026-12-27)

- Every export, field and namespace has a doc comment, and curried functions state the type of the
  function they give back. Nothing behaves differently.

## 0.4.0 (2026-12-27): rewritten (breaking)

The 2021 releases, up to 0.3.0, came from `cosys-work/tr33ngl`. This version keeps their ideas and
none of their API. These faults were in 0.3.0:

- `fmap`, `bind` and `apply` threw a `TypeError` on every call, because the check for "is this a
  functor?" called `hasOwnProperty` without its object. The law checks threw for the same reason.
- `new Either(l, r)` threw, and `new Just(5).value` was `{}`: both read a field through `super`,
  which sees only methods.
- An array was not recognised as one, so `new Listoid([1, 2, 3])` had length 1. The flag that chose
  between one value and many was also the wrong way round.
- The laws compared new objects with `===`, so they could never have held.
- A monoid's `id()` gave back the value itself in place of an identity, and `assocOp` threw a
  `TypeError` because it called an object as a function.
- `rxtiv2prom` gave a promise that never settled, for observables and for functions.
- A `null` or `undefined` returned by the code under `result()` counted as a failure.
- The package did not pass a strict type check, and its files imported the package by its own name.

What replaced each part:

| 0.3.0                                                     | Now                                                          |
| --------------------------------------------------------- | ------------------------------------------------------------ |
| `Maybe`, `Just`, `Nothing`, `maybe`                       | `Maybe.just`, `Maybe.nothing`, `Maybe.fromNullable`          |
| `Either`, `Left`, `Right`                                 | `Either.left`, `Either.right`                                |
| `Result`, `Pass`, `Fail`, `result`                        | `Result.pass`, `Result.fail`, `Result.attempt`               |
| `Listoid`, `FixedLenListoid`                              | `List`, over read-only arrays                                |
| `fmap`, `bind`, `join`, `pure` on classes                 | `map` and `flatMap` functions, and `pure` on each `monad`    |
| `Functorial`, `Applicativity`, `Monadic`                  | `Functor`, `Applicative`, `Monad`                            |
| `FunctorLaws`, `MonadicLaws`                              | `Laws.functor`, `Laws.monad`, which give the counterexamples |
| `Magma`, `Groupoid`, `AbstractMonoid`, `AdditiveMonoid`   | `Algebra`                                                    |
| `Nominator`, `nominate`, `isNomT`                         | `nominator`, `Nom`, `matchTag`                               |
| `equivalence`, `isEqual`                                  | `equals`                                                     |
| `Reactable`, `rxtiv2prom`, `rxtiv2obs`                    | `Task`                                                       |
| `HGraph`, `Graphoid`, `HyperGraph`, `CartesianPlaneIndex` | `@cosys/graphoidal`                                          |

RxJS, `tslib` and `@codewithdan/observable-store` are no longer dependencies.
