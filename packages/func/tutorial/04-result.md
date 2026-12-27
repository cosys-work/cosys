# 4. Work that can fail

`Maybe` says that there is no value. `Result` also says why. It is a `pass` with a value or a `fail` with an error, and both types are visible to the caller:

```ts
import { pipe, Result } from '@cosys/func';

const parse = (text: string): Result.Result<string, number> => {
  const n = Number(text);
  return text.trim() === '' || Number.isNaN(n)
    ? Result.fail(`"${text}" is not a number`)
    : Result.pass(n);
};

parse('42'); // => { type: 'pass', value: 42 }
parse('forty'); // => { type: 'fail', error: '"forty" is not a number' }
```

## Steps in a row

`map`, `flatMap` and `match` work as they did for `Maybe`. A failure skips the remaining steps:

```ts
const root = (n: number): Result.Result<string, number> =>
  n < 0 ? Result.fail(`${n} has no real square root`) : Result.pass(Math.sqrt(n));

const rootOf = (text: string) => pipe(parse(text), Result.flatMap(root));

rootOf('9'); // => { type: 'pass', value: 3 }
rootOf('-9'); // => { type: 'fail', error: '-9 has no real square root' }
rootOf('nine'); // => { type: 'fail', error: '"nine" is not a number' }
```

## Code that throws

A function's type does not mention the errors it throws, so a caller can easily forget them. `attempt` runs such code and turns what it throws into a `fail`:

```ts
const json = (text: string): Result.Result<string, unknown> =>
  Result.attempt(
    () => JSON.parse(text) as unknown,
    () => 'not JSON',
  );

json('[1, 2]'); // => { type: 'pass', value: [1, 2] }
json('[1, 2'); // => { type: 'fail', error: 'not JSON' }
```

Going the other way, `getOrThrow` gives the value or throws. It suits tests and the last line of a script.

## The first failure, or all of them

`Result.all` stops at the first failure. A person filling in a form wants to hear about every mistake at once, and `validate` does that:

```ts
const inRange = (low: number, high: number) =>
  Result.fromPredicate(
    (n: number) => n >= low && n <= high,
    (n) => `${n} is not between ${low} and ${high}`,
  );

const dateOf = (day: string, month: string) =>
  Result.validate({
    day: pipe(parse(day), Result.flatMap(inRange(1, 31))),
    month: pipe(parse(month), Result.flatMap(inRange(1, 12))),
  });

dateOf('14', '4'); // => { type: 'pass', value: { day: 14, month: 4 } }
dateOf('40', 'April');
// => { type: 'fail', error: { day: '40 is not between 1 and 31', month: '"April" is not a number' } }
```

## When neither side is an error

`Either` has the same shape with neutral names, `left` and `right`. Use it for a value of one kind or another, such as an email address or a phone number. Use `Result` when one side means that something went wrong.

## Exercise

Read a list of numbers written as `'3, 4, 5'` and give their sum, or the first thing that is not a number.

<details>
<summary>Answer</summary>

```ts
const sumOf = (text: string): Result.Result<string, number> =>
  pipe(
    Result.all(text.split(',').map(parse)),
    Result.map((numbers) => numbers.reduce((a, b) => a + b, 0)),
  );

sumOf('3, 4, 5'); // => { type: 'pass', value: 12 }
sumOf('3, x, y'); // => { type: 'fail', error: '" x" is not a number' }
```

</details>

Next: [Names for values](05-names.md)
