---
name: cosys-func
description: Write functional TypeScript with @cosys/func, a dependency-free library of pipe, Maybe, Either, Result, List, Task, named values, monoids and law checks. Use when handling missing values or failures without exceptions, collecting form errors, folding data, checking that an operation is associative, or teaching any of these.
---

# @cosys/func

Functions take their data last, so they go in a `pipe`. `Maybe`, `Either`, `Result`, `List`, `Task`, `Algebra` and `Laws` are namespaces; a type has its namespace's name, as in `Maybe.Maybe<number>`.

```ts
import { Algebra, Laws, List, Maybe, type Nom, nominator, pipe, Result, Task } from '@cosys/func';

pipe(
  [1, 2, 3],
  List.find((n) => n > 1),
  Maybe.map((n) => n * 10),
); // => { type: 'just', value: 20 }
pipe(
  Maybe.nothing,
  Maybe.getOrElse(() => 0),
); // => 0
```

Failures are values. `flatMap` stops at the first, and `validate` gathers one for each field:

```ts
const positive = Result.fromPredicate(
  (n: number) => n > 0,
  (n) => `${n} is not positive`,
);

pipe(
  positive(2),
  Result.flatMap((n) => positive(n - 5)),
); // => { type: 'fail', error: '-3 is not positive' }
Result.validate({ width: positive(-1), height: positive(3) });
// => { type: 'fail', error: { width: '-1 is not positive' } }
Result.attempt(
  () => JSON.parse('{') as unknown,
  () => 'bad JSON',
); // => { type: 'fail', error: 'bad JSON' }
await Task.retry(3)(Task.attempt(async () => 'ok', String))(); // => { type: 'pass', value: 'ok' }
```

Combine data with a monoid, and check a new one before relying on it:

```ts
const stats = Algebra.struct<{ count: number; max: number }>({
  count: Algebra.sum,
  max: Algebra.max,
});

pipe(
  [3, 9, 4],
  List.foldMap(stats, (n) => ({ count: 1, max: n })),
); // => { count: 3, max: 9 }
Laws.monoid(stats, [
  { count: 1, max: 2 },
  { count: 0, max: 7 },
]); // => []
```

Give a checked value a name, so that an unchecked one cannot be passed for it:

```ts
const Slug = nominator('Slug', (s: string) => /^[a-z-]+$/.test(s));
type Slug = Nom<'Slug', string>;
const url = (slug: Slug): string => `/posts/${slug}`;

pipe(Slug.make('hello-there'), Result.map(url)); // => { type: 'pass', value: '/posts/hello-there' }
```

## Rules

- Do not throw for an expected failure. Return a `Result`, and wrap code that throws in `attempt`.
- `getOrThrow` is for tests and the last line of a script.
- `Maybe.fromNullable` drops only `null` and `undefined`; `0`, `''` and `false` are kept.
- A `Task` starts when it is called, and again on every call. Build it first and call it once.
- `Laws` tries the samples it is given. An empty answer is evidence and no proof, so give it awkward samples.
- `Algebra.sum` keeps its laws for whole numbers. Decimals round, and the rounding depends on the grouping.
- `equals` compares data. Functions and class instances are equal only to themselves.

More: [README](../../README.md) and the [tutorial](../../tutorial/README.md).
