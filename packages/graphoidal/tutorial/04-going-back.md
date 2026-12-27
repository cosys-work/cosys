# 4. Going back

A path follows the arrows. A walk may also take an edge against its arrow, so every walk has a way back.

```ts
import { Laws, pipe, Maybe } from '@cosys/func';
import { groupoidLaws, Space, walkOf, walks } from '@cosys/graphoidal';

const high = walkOf({ from: 'a', to: 'b', edges: ['high'] });
const low = walkOf({ from: 'b', to: 'c', edges: ['low'] });

walks.inverse(high); // => { from: 'b', to: 'a', steps: [{ edge: 'high', forward: false }] }
```

A step taken and at once undone is dropped. Going out and straight back is the same as staying at home:

```ts
walks.andThen(high, walks.inverse(high)); // => { type: 'just', value: { from: 'a', to: 'a', steps: [] } }
```

This also happens in the middle of a longer walk. Go along `high` and `low`, then back along `low`, and only `high` is left:

```ts
pipe(
  walks.andThen(high, low),
  Maybe.flatMap((both) => walks.andThen(both, walks.inverse(low))),
); // => { type: 'just', value: { from: 'a', to: 'b', steps: [{ edge: 'high', forward: true }] } }
```

## A groupoid

A category in which every arrow can be undone is a groupoid. The laws are those of a category, and one more: an arrow and its inverse combine to nothing.

```ts
groupoidLaws(walks, [high, low, walks.inverse(high)]); // => []
```

Compare the table in [chapter 7 of the `func` tutorial](../../func/tutorial/07-combining.md). A monoid is a category with one thing in it, and a group is a groupoid with one thing in it.

Moves in space are a group. Any two moves combine, wherever you start, and each can be undone:

```ts
const { combine, inverse, empty } = Space.translation;
const move = Space.point(2, -1);

combine(move, inverse(move)); // => { x: 0, y: 0, z: 0, t: 0n }
Laws.group(Space.translation, [empty, move, Space.point(5, 5, 5, 60n)]); // => []
```

`t` is time, as a `bigint`. A `number` cannot hold the nanoseconds since 1970 exactly.

## Exercise

Two roads, `high` and `scenic`, both lead from `a` to `b`. Go out by one and back by the other. Is that the same as staying at home?

<details>
<summary>Answer</summary>

You end where you began, and the walk still has two steps. They use different edges, so they do not cancel.

```ts
const scenic = walkOf({ from: 'a', to: 'b', edges: ['scenic'] });
const round = walks.andThen(high, walks.inverse(scenic));

pipe(
  round,
  Maybe.map((w) => [w.from, w.to, w.steps.length]),
); // => { type: 'just', value: ['a', 'a', 2] }
```

A walk like this one, which returns to its start without cancelling, exists only when the graph has a loop.

</details>

Next: [Edges with many ends](05-hypergraphs.md)
