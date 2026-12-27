# @cosys/func

A small functional standard library in TypeScript, with no dependencies. It is also a course: the [tutorial](tutorial/README.md) goes from the first value to monads and tasks in nine chapters.

For a coding agent: [`skills/cosys-func/SKILL.md`](skills/cosys-func/SKILL.md) has short examples and the rules to keep.

```ts
import { List, Maybe, pipe, Result } from '@cosys/func';

const parse = (text: string): Result.Result<string, number> =>
  /^\d+$/.test(text) ? Result.pass(Number(text)) : Result.fail(`not a number: ${text}`);

pipe(['3', '4'], List.map(parse), Result.all); // => { type: 'pass', value: [3, 4] }
pipe(['3', 'x'], List.map(parse), Result.all); // => { type: 'fail', error: 'not a number: x' }
pipe(
  [3, 4],
  List.head,
  Maybe.getOrElse(() => 0),
); // => 3
```

## What is in it

| Name                                                      | What it is for                                                       |
| --------------------------------------------------------- | -------------------------------------------------------------------- |
| `pipe`, `flow`, `compose`, `identity`, `constant`, `flip` | joining functions                                                    |
| `equals`                                                  | comparing data by content                                            |
| `matchTag`, `nominator`                                   | telling cases apart, and names the compiler checks                   |
| `Maybe`                                                   | a value that may be missing                                          |
| `Result`                                                  | work that can fail, with the error in its type                       |
| `Either`                                                  | one of two things, neither of them an error                          |
| `List`                                                    | read-only arrays                                                     |
| `Task`                                                    | asynchronous work that waits to be started                           |
| `Algebra`                                                 | semigroups, monoids and groups                                       |
| `Laws`                                                    | checks that an algebra, functor, applicative or monad keeps its laws |
| `Functor`, `Applicative`, `Monad`, `monad`                | the shape the contexts share, for writing your own                   |

Values are plain objects and arrays. They can be logged, compared, sent as JSON and read without this library.

Version 0.3.0 and earlier, from 2021, had a different API. [`CHANGELOG.md`](CHANGELOG.md) says what replaced each part.

This package is licensed under the Apache License 2.0 (`LICENSE`).
