# 2. Finding a way

```ts
import { Maybe, pipe, Result } from '@cosys/func';
import {
  breadthFirst,
  components,
  depthFirst,
  Graph,
  shortestPath,
  Space,
  topological,
} from '@cosys/graphoidal';

const map = Result.getOrThrow(
  Graph.make({
    nodes: { a: 'Ashton', b: 'Birch', c: 'Combe', d: 'Dale', i: 'Island' },
    edges: { high: ['a', 'b', 12], low: ['b', 'c', 7], ferry: ['a', 'c', 30], lane: ['b', 'd', 4] },
  }),
);
```

`breadthFirst` visits the near nodes before the far ones. `depthFirst` follows each way to its end before it tries the next:

```ts
breadthFirst('a')(map); // => ['a', 'b', 'c', 'd']
depthFirst('a')(map); // => ['a', 'b', 'c', 'd']
components(map); // => [['a', 'b', 'c', 'd'], ['i']]
```

The two orders happen to agree on this map. The exercise asks for one where they differ.

## The shortest path

With no cost given, every edge costs 1 and the path with the fewest edges wins:

```ts
shortestPath('a', 'c')(map); // => { type: 'just', value: { from: 'a', to: 'c', edges: ['ferry'] } }
```

The ferry is one edge but 30 km. Count kilometres, and the two roads are shorter at 19:

```ts
const byRoad = shortestPath('a', 'c', (road: { label: number }) => road.label)(map);
byRoad; // => { type: 'just', value: { from: 'a', to: 'c', edges: ['high', 'low'] } }

shortestPath('a', 'i')(map); // => { type: 'nothing' }
```

The method is Dijkstra's. It relies on a longer path never costing less, so a cost below zero throws a `RangeError`.

## A maze

`Space.grid` makes a graph of squares with an edge each way between neighbours. Its last argument says which squares are open:

```ts
const maze = ['..#.', '#.#.', '....'];
const floor = Space.grid(4, 3, (x, y) => maze[y]?.[x] === '.');

const way = shortestPath(Space.cell(0, 0), Space.cell(3, 0))(floor);
pipe(
  way,
  Maybe.map((path) => path.edges.length),
); // => { type: 'just', value: 7 }
```

## What comes first

If an arrow means "must be done before", `topological` gives an order in which to do things. When the arrows go round in a circle no such order exists, and the failure holds the nodes of the circle:

```ts
const dressing = Result.getOrThrow(
  Graph.make({
    nodes: { shoes: null, socks: null, coat: null, shirt: null },
    edges: { feet: ['socks', 'shoes', null], top: ['shirt', 'coat', null] },
  }),
);
topological(dressing); // => { type: 'pass', value: ['socks', 'shirt', 'shoes', 'coat'] }

pipe(
  dressing,
  Graph.addEdge('silly', { from: 'shoes', to: 'socks', label: null }),
  Result.flatMap(topological),
  Result.mapFail((e) => e.type),
); // => { type: 'fail', error: 'cycle' }
```

## Exercise

Make a graph with four nodes on which `breadthFirst` and `depthFirst` give different orders.

<details>
<summary>Answer</summary>

One node needs two ways out, and the first of them must go on further:

```ts
const fork = Result.getOrThrow(
  Graph.make({
    nodes: { start: 0, left: 0, right: 0, end: 0 },
    edges: { l: ['start', 'left', 0], r: ['start', 'right', 0], on: ['left', 'end', 0] },
  }),
);
breadthFirst('start')(fork); // => ['start', 'left', 'right', 'end']
depthFirst('start')(fork); // => ['start', 'left', 'end', 'right']
```

</details>

Next: [Paths compose](03-paths.md)
