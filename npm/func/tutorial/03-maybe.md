# 3. Values that may be missing

Looking something up may find nothing. JavaScript says so with `undefined`, which is easy to pass along by accident until something far away breaks. A `Maybe` is either `just` a value or `nothing`:

```ts
import { Maybe, pipe } from '@cosys/func';

const ages = new Map([
  ['asha', 34],
  ['bikram', 0],
]);
const ageOf = (name: string): Maybe.Maybe<number> => Maybe.fromNullable(ages.get(name));

ageOf('asha'); // => { type: 'just', value: 34 }
ageOf('chandra'); // => { type: 'nothing' }
```

`fromNullable` turns only `null` and `undefined` into nothing. Bikram is a newborn, and the age of 0 is kept:

```ts
ageOf('bikram'); // => { type: 'just', value: 0 }
```

## Working inside

`Maybe.map` changes the value if there is one, and otherwise gives back `nothing`:

```ts
const nextYear = (age: number): number => age + 1;

pipe(ageOf('asha'), Maybe.map(nextYear)); // => { type: 'just', value: 35 }
pipe(ageOf('chandra'), Maybe.map(nextYear)); // => { type: 'nothing' }
```

If the next step may also find nothing, `map` would leave you with a maybe inside a maybe. `flatMap` keeps it flat:

```ts
const bestFriend = new Map([
  ['asha', 'bikram'],
  ['bikram', 'chandra'],
]);
const friendOf = (name: string): Maybe.Maybe<string> => Maybe.fromNullable(bestFriend.get(name));

pipe(friendOf('asha'), Maybe.flatMap(ageOf)); // => { type: 'just', value: 0 }
pipe(friendOf('bikram'), Maybe.flatMap(ageOf)); // => { type: 'nothing' }
```

Bikram has a friend whose age is unknown. The pipe covers that case, and the case of a person with no friend, without an `if`.

## Getting out

At the end you usually want a plain value, and the compiler makes you say what happens when there is none:

```ts
const describe = Maybe.match({
  just: (age: number) => `${age} years old`,
  nothing: () => 'age unknown',
});

describe(ageOf('asha')); // => '34 years old'
describe(ageOf('chandra')); // => 'age unknown'

pipe(
  ageOf('chandra'),
  Maybe.getOrElse(() => -1),
); // => -1
```

The fallback is a function, so an expensive one costs nothing when it is not needed.

## Exercise

Write `ageGap`, which gives the difference between two people's ages, or nothing if either is unknown.

<details>
<summary>Answer</summary>

```ts
const ageGap = (a: string, b: string): Maybe.Maybe<number> =>
  pipe(
    ageOf(a),
    Maybe.flatMap((x) =>
      pipe(
        ageOf(b),
        Maybe.map((y) => Math.abs(x - y)),
      ),
    ),
  );

ageGap('asha', 'bikram'); // => { type: 'just', value: 34 }
ageGap('asha', 'chandra'); // => { type: 'nothing' }
```

`Maybe.all([ageOf(a), ageOf(b)])` also works. It gives both ages or nothing.

</details>

Next: [Work that can fail](04-result.md)
