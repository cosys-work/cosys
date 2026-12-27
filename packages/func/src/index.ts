/**
 * A small functional standard library with no dependencies: `pipe`, `Maybe`, `Either`, `Result`,
 * `List`, `Task`, named values, monoids and groups, and the laws they keep, as code that checks
 * them. The `tutorial` folder teaches it from the first value up.
 *
 * ```ts
 * import { List, Maybe, pipe } from '@cosys/func';
 *
 * pipe([3, 4], List.head, Maybe.map((n) => n * 2), Maybe.getOrElse(() => 0)); // 6
 * ```
 *
 * @module
 */
export { compose, constant, flip, flow, type Fn, identity, pipe } from './function.ts';
export { type Equal, equals } from './equal.ts';
export {
  type Handlers,
  matchTag,
  type Nom,
  type Nominator,
  nominator,
  type NotNamed,
  type Tagged,
} from './tagged.ts';
export {
  type Applicative,
  type Functor,
  type Kind,
  type Monad,
  monad,
  type MonadCore,
  type TypeLambda,
} from './kind.ts';
export type { Group, Magma, Monoid, Semigroup } from './algebra.ts';
/** Ways to combine two values into one: monoids, groups, and tools to build them. */
export * as Algebra from './algebra.ts';
/** One of two things, neither of them an error. */
export * as Either from './either.ts';
/** Checks that an algebra or a context keeps its laws, with the inputs that break them. */
export * as Laws from './laws.ts';
/** Functions on read-only arrays, for use in a pipe. */
export * as List from './list.ts';
/** Values that may be missing. */
export * as Maybe from './maybe.ts';
/** Work that can fail, with the error in its type. */
export * as Result from './result.ts';
/** Asynchronous work that waits to be started. */
export * as Task from './task.ts';
