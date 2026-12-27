# 3. Paths compose

A path is a start, an end, and the edges between, in order.

```ts
import { Algebra, compose, Maybe, pipe, Result } from '@cosys/func';
import { categoryLaws, Graph, interpret, oneObject, pathOf, paths, stay } from '@cosys/graphoidal';

const map = Result.getOrThrow(
  Graph.make({
    nodes: { a: 'Ashton', b: 'Birch', c: 'Combe' },
    edges: { high: ['a', 'b', 12], low: ['b', 'c', 7] },
  }),
);

const high = { from: 'a', to: 'b', edges: ['high'] };
const low = { from: 'b', to: 'c', edges: ['low'] };
```

`andThen` joins two paths when the first ends where the second starts, and otherwise gives nothing:

```ts
paths.andThen(high, low); // => { type: 'just', value: { from: 'a', to: 'c', edges: ['high', 'low'] } }
paths.andThen(low, high); // => { type: 'nothing' }
```

Every node also has the path that stays put, which adds nothing to a journey:

```ts
paths.andThen(stay('a'), high); // => { type: 'just', value: { from: 'a', to: 'b', edges: ['high'] } }
```

## A category

Chapter 2 of the `func` tutorial found the same two laws for functions: grouping does not matter, and `identity` changes nothing. Things with arrows between them that obey those laws form a category. In one category the things are types and the arrows are functions. In this one the things are nodes and the arrows are paths.

```ts
categoryLaws(paths, [stay('a'), high, low]); // => []
```

A monoid is a category too, with a single thing. Every value is an arrow from that thing to itself, so any two of them meet:

```ts
oneObject(Algebra.text).andThen('ab', 'c'); // => { type: 'just', value: 'abc' }
categoryLaws(oneObject(Algebra.text), ['', 'a', 'bc']); // => []
```

## Giving paths a meaning

The category of paths assumes nothing beyond the graph, and is called the free category on it. To give every path a meaning you need only decide what one edge means and how to combine two meanings. `interpret` does the rest:

```ts
const length = interpret(Algebra.sum, (road: { label: number }) => road.label)(map);
const longest = interpret(Algebra.max, (road: { label: number }) => road.label)(map);

const trip = pathOf('a', ['high', 'low'])(map);
pipe(trip, Maybe.map(length)); // => { type: 'just', value: 19 }
pipe(trip, Maybe.map(longest)); // => { type: 'just', value: 12 }
```

You can interpret two paths and combine the answers, or join the paths and interpret the result, and get the same thing. A map between categories that respects composition in this way is called a functor. The functors in the `func` tutorial are the case where both categories are types and functions.

```ts
length({ from: 'a', to: 'c', edges: ['high', 'low'] }) === length(high) + length(low); // => true
```

## Exercise

Let each edge's label be a function on numbers. Interpret a path as the function that applies all of them in order.

<details>
<summary>Answer</summary>

`Algebra.endo` is the monoid of functions from a type to itself, run left to right.

```ts
type Change = (n: number) => number;

const machine = Result.getOrThrow(
  Graph.make<null, Change>({
    nodes: { raw: null, scaled: null, done: null },
    edges: { scale: ['raw', 'scaled', (n) => n * 10], shift: ['scaled', 'done', (n) => n + 1] },
  }),
);
const run = interpret(Algebra.endo<number>(), (e: { label: Change }) => e.label)(machine);

pipe(
  pathOf('raw', ['scale', 'shift'])(machine),
  Maybe.map((path) => run(path)(4)),
); // => { type: 'just', value: 41 }
compose(
  (n: number) => n + 1,
  (n: number) => n * 10,
)(4); // => 41
```

</details>

Next: [Going back](04-going-back.md)
