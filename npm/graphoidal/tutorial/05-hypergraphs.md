# 5. Edges with many ends

An ordinary edge joins two nodes, but a meeting can have five people in it. A hyperedge joins any number of nodes, and a graph made of hyperedges is a hypergraph.

```ts
import { equals, pipe, Result } from '@cosys/func';
import { components, Graph, Hypergraph, shortestPath } from '@cosys/graphoidal';

const clubs = Result.getOrThrow(
  Hypergraph.make({
    nodes: { ana: 31, bo: 45, cy: 28, di: 60 },
    edges: { chess: [['ana', 'bo'], 'Tuesdays'], choir: [['bo', 'cy'], 'Fridays'] },
  }),
);

Hypergraph.memberships('bo')(clubs); // => ['chess', 'choir']
```

## The dual

`dual` swaps nodes and edges, so each person becomes a hyperedge that joins their clubs:

```ts
const people = Hypergraph.dual(clubs);

[...(people.edges.get('bo')?.members ?? [])]; // => ['chess', 'choir']
equals(Hypergraph.dual(people), clubs); // => true
```

Taking the dual twice gives back what you started with. That includes Di, who is in no club and becomes an empty hyperedge in between.

## Back to ordinary graphs

A hypergraph can be drawn as a graph with two kinds of node, one for people and one for clubs, and an arrow for each membership. It is called the Levi graph, and everything from the earlier chapters works on it:

```ts
const drawn = Hypergraph.levi(clubs);

components(drawn).length; // => 2
Graph.successors('node:bo')(drawn); // => ['edge:chess', 'edge:choir']
```

There are two groups: the three people who share clubs, and Di.

## Exercise

Members of a club pass messages to each other, and on to the other clubs they belong to. How many clubs does a message pass through on its way from Ana to Cy? The arrows run from people to clubs, so you will need to add the ones back.

<details>
<summary>Answer</summary>

Add a reversed copy of every edge. The path then alternates between people and clubs, so half its length is the number of clubs.

```ts
const bothWays = [...drawn.edges].reduce(
  (graph, [id, { from, to, label }]) =>
    pipe(graph, Result.flatMap(Graph.addEdge(`back ${id}`, { from: to, to: from, label }))),
  Result.pass(drawn) as Result.Result<Graph.GraphError, typeof drawn>,
);

pipe(Result.getOrThrow(bothWays), shortestPath('node:ana', 'node:cy'), (found) =>
  found.type === 'just' ? found.value.edges.length / 2 : 0,
); // => 2
```

</details>
