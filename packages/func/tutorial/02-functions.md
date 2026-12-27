# 2. Functions and pipes

A function takes a value and gives another. When one function's output type is the next one's input type, the two fit together.

```ts
const trim = (s: string): string => s.trim();
const words = (s: string): readonly string[] => s.split(/\s+/);
const count = (items: readonly unknown[]): number => items.length;

count(words(trim('  one two three '))); // => 3
```

Nested calls read from the inside out. `pipe` takes the value first and then the functions in the order they run:

```ts
import { compose, flow, identity, pipe } from '@cosys/func';

pipe('  one two three ', trim, words, count); // => 3
```

`flow` does the same without the value, and gives you a new function:

```ts
const wordCount = flow(trim, words, count);

wordCount(' to be or not to be '); // => 6
```

`compose(g, f)` is the mathematician's order, "g after f". It joins two functions and runs the second argument first.

```ts
compose(count, words)('a b'); // => 2
```

## One argument at a time

The functions in a pipe take one argument. A function that needs two can take the first and give back a function that waits for the second. This is called currying.

```ts
const times =
  (n: number) =>
  (m: number): number =>
    n * m;
const double = times(2);

pipe(5, double, times(10)); // => 100
```

Everything in `@cosys/func` that belongs in a pipe is written this way, with the data last.

## Two laws

Function composition obeys two laws. Monoids and monads obey versions of them in later chapters.

Grouping does not matter. `compose(h, compose(g, f))` and `compose(compose(h, g), f)` are the same function, which is why `pipe` needs no brackets.

`identity`, which gives back its argument, changes nothing on either side:

```ts
pipe(4, identity, double) === double(4); // => true
pipe(4, double, identity) === double(4); // => true
```

## Exercise

Write `initials`, which turns `'ada king lovelace'` into `'AKL'`, as a `flow` of small functions.

<details>
<summary>Answer</summary>

```ts
const firstLetters = (items: readonly string[]): readonly string[] =>
  items.map((w) => w.slice(0, 1));
const joined = (items: readonly string[]): string => items.join('');
const upper = (s: string): string => s.toUpperCase();

const initials = flow(words, firstLetters, flow(joined, upper));

initials('ada king lovelace'); // => 'AKL'
```

By the first law, you could also write all four in a row without the inner `flow` and get the same answer.

</details>

Next: [Values that may be missing](03-maybe.md)
