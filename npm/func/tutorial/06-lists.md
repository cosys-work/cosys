# 6. Lists

A `List` is a read-only array, so any array will do. The functions in `List` take the list last, for use in a pipe, and never change the one they are given.

```ts
import { List, Maybe, pipe } from '@cosys/func';

const readings = [
  { day: 'Mon', steps: 4200 },
  { day: 'Tue', steps: 9100 },
  { day: 'Wed', steps: 7300 },
];

pipe(
  readings,
  List.filter((r) => r.steps > 5000),
  List.map((r) => r.day),
); // => ['Tue', 'Wed']
```

## Asking for an item

`items[0]` gives `undefined` for an empty list. It also gives `undefined` for a list whose first item is `undefined`. `List.head` tells the two apart:

```ts
List.head([]); // => { type: 'nothing' }
List.head([undefined]); // => { type: 'just', value: undefined }

pipe(
  readings,
  List.sortBy((r) => -r.steps),
  List.head,
  Maybe.map((r) => r.day),
); // => { type: 'just', value: 'Tue' }
```

`at`, `last` and `find` give a `Maybe` too.

## Folding

Folding a list means going through it item by item while keeping a running total. `reduce` takes the starting total and a function that adds one item to it:

```ts
const totalSteps = List.reduce(0, (total: number, r: { steps: number }) => total + r.steps);

totalSteps(readings); // => 20600
totalSteps([]); // => 0
```

Many list functions are folds. This is `map`, written as one:

```ts
const mapByFolding = <A, B>(f: (a: A) => B) =>
  List.reduce<A, readonly B[]>([], (done, a) => [...done, f(a)]);

mapByFolding((n: number) => n * n)([1, 2, 3]); // => [1, 4, 9]
```

It copies the growing list at every step, so use the real `List.map` in programs.

## Zero, one or many

`flatMap` lets each item become any number of items. `filterMap` maps and keeps what was found:

```ts
pipe(
  [1, 2, 3],
  List.flatMap((n) => List.range(0, n)),
); // => [0, 0, 1, 0, 1, 2]

const digit = (s: string): Maybe.Maybe<number> =>
  /^\d$/.test(s) ? Maybe.just(Number(s)) : Maybe.nothing;

pipe([...'a1b2'], List.filterMap(digit)); // => [1, 2]
```

## Exercise

Given a sentence, find the length that the most words have.

<details>
<summary>Answer</summary>

Group the words by length, sort the groups with the largest first, and take the first group's key.

```ts
const commonLength = (sentence: string): Maybe.Maybe<number> =>
  pipe(
    sentence.split(/\s+/).filter((w) => w !== ''),
    List.groupBy((w) => w.length),
    (groups) => [...groups],
    List.sortBy(([, group]) => -group.length),
    List.head,
    Maybe.map(([length]) => length),
  );

commonLength('the cat sat on a mat'); // => { type: 'just', value: 3 }
commonLength(''); // => { type: 'nothing' }
```

</details>

Next: [Combining things](07-combining.md)
