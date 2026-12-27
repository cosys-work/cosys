# 1. Graphs

A graph is a set of nodes and the edges between them. Here an edge is an arrow: it leads from one node to another. Nodes and edges have ids, and each carries a label of whatever type you like.

```ts
import { pipe, Result } from '@cosys/func';
import { Graph } from '@cosys/graphoidal';

const roads = Graph.make({
  nodes: { a: 'Ashton', b: 'Birch', c: 'Combe' },
  edges: { high: ['a', 'b', 12], low: ['b', 'c', 7], ferry: ['a', 'c', 30] },
});

roads.type; // => 'pass'
```

`make` gives a `Result`, because an edge might lead to a node that is not there:

```ts
Graph.make({ nodes: { a: 'Ashton' }, edges: { bridge: ['a', 'z', 1] } });
// => { type: 'fail', error: { type: 'missing-node', edge: 'bridge', node: 'z' } }
```

Every graph you get from these functions has both ends of every edge, so later code does not check for it.

```ts
const map = Result.getOrThrow(roads);

Graph.successors('a')(map); // => ['b', 'c']
Graph.predecessors('c')(map); // => ['b', 'a']
Graph.outgoing('a')(map); // => ['high', 'ferry']
```

Edges have ids of their own so that two nodes can have several between them, such as a road and a railway.

## Changing one

A graph never changes. Each operation gives a new one and leaves the old one as it was:

```ts
const noFerry = Graph.removeEdge('ferry')(map);

Graph.successors('a')(noFerry); // => ['b']
Graph.successors('a')(map); // => ['b', 'c']
```

`mapNodes` and `mapEdges` change labels and leave the shape alone. Each one obeys the functor laws, one for the node labels and one for the edge labels:

```ts
const inMiles = Graph.mapEdges((km: number) => km / 1.609)(map);

Math.round(inMiles.edges.get('ferry')?.label ?? 0); // => 19
```

## Exercise

Add a road of length 9 from Combe to a new town, Dale.

<details>
<summary>Answer</summary>

Add the node before the edge that needs it. `setNode` always works, but `addEdge` can be refused, so it gives a `Result`.

```ts
const withDale = pipe(
  map,
  Graph.setNode('d', 'Dale'),
  Graph.addEdge('lane', { from: 'c', to: 'd', label: 9 }),
  Result.map(Graph.successors('c')),
);
withDale; // => { type: 'pass', value: ['d'] }
```

</details>

Next: [Finding a way](02-search.md)
