# 7. Combining things

Adding numbers, joining strings and appending lists have something in common. Each takes two of a kind and gives one of the same kind. Mathematics names such operations by what can be relied on:

| Name      | What it adds                                             |
| --------- | -------------------------------------------------------- |
| Magma     | a way to `combine` two into one                          |
| Semigroup | grouping does not matter: `(a + b) + c` is `a + (b + c)` |
| Monoid    | an `empty` that changes nothing                          |
| Group     | an `inverse` that takes each value back to `empty`       |

```ts
import { Algebra, Laws, List, type Monoid, pipe } from '@cosys/func';

Algebra.sum.combine(2, 3); // => 5
Algebra.text.combine('ab', 'c'); // => 'abc'
Algebra.text.empty; // => ''
Algebra.sum.inverse(5); // => -5
```

## What the laws are good for

Because a monoid has an `empty`, `List.fold` has an answer even for an empty list:

```ts
List.fold(Algebra.sum)([1, 2, 3]); // => 6
List.fold(Algebra.text)(['a', 'b']); // => 'ab'
List.fold(Algebra.max)([]); // => -Infinity
```

Because grouping does not matter, you can split the work. Fold each half of a list on its own machine, combine the two answers, and the result is the same:

```ts
const numbers = List.range(1, 101);
const total = List.fold(Algebra.sum);

total(numbers); // => 5050
total(List.chunk(30)(numbers).map(total)); // => 5050
```

With an inverse you can take a value back out of a total without adding up the rest again.

## Building bigger ones

If you can combine each field, you can combine the record. This makes a summary in one pass over the data:

```ts
interface Summary {
  readonly count: number;
  readonly total: number;
  readonly longest: number;
}

const summary: Monoid<Summary> = Algebra.struct<Summary>({
  count: Algebra.sum,
  total: Algebra.sum,
  longest: Algebra.max,
});

pipe(
  [12, 45, 30],
  List.foldMap(summary, (minutes) => ({ count: 1, total: minutes, longest: minutes })),
); // => { count: 3, total: 87, longest: 45 }
```

## Checking the laws

The compiler cannot tell whether grouping matters. `Laws` can look for a counterexample. It tries every triple from the samples you give it, and lists what broke:

```ts
Laws.group(Algebra.modulo(12), List.range(0, 12)); // => []

const minus = Algebra.monoid(0, (a: number, b: number) => a - b);
Laws.monoid(minus, [1])[0];
// => { law: 'associativity', inputs: [1, 1, 1], left: -1, right: 1 }
```

`(1 - 1) - 1` is -1 and `1 - (1 - 1)` is 1, so subtraction is not a monoid. When the list of violations is empty, none of your samples broke a law. A value you did not try still could, so include awkward ones such as zero and negative numbers.

Adding decimal numbers breaks associativity, because computers round them and the rounding depends on the grouping:

```ts
Laws.semigroup(Algebra.sum, [0.1, 0.2, 0.3]).length > 0; // => true
```

## Exercise

Is the average of two numbers, `(a + b) / 2`, a semigroup? Use `Laws` to find out. Then make a monoid from which an average can be computed.

<details>
<summary>Answer</summary>

It is not. The average of averages depends on the grouping:

```ts
const mean = Algebra.semigroup((a: number, b: number) => (a + b) / 2);
Laws.semigroup(mean, [0, 4]).length > 0; // => true
```

Carry the count and the total, which do combine, and divide once at the end:

```ts
interface Tally {
  readonly count: number;
  readonly total: number;
}
const tally = Algebra.struct<Tally>({ count: Algebra.sum, total: Algebra.sum });
const averageOf = (t: Tally): number => t.total / t.count;

pipe(
  [1, 2, 6],
  List.foldMap(tally, (n) => ({ count: 1, total: n })),
  averageOf,
); // => 3
```

</details>

Next: [The shape they share](08-shape.md)
