# @cosys/graphoidal

Graphs, hypergraphs and the categories they generate, as values that never change. It is built on [`@cosys/func`](../func/README.md) and depends on nothing else. The [tutorial](tutorial/README.md) starts from three towns on a map and ends at groupoids and hypergraphs.

For a coding agent: [`skills/cosys-graphoidal/SKILL.md`](skills/cosys-graphoidal/SKILL.md) has short examples and the rules to keep.

```ts
import { Algebra, Maybe, pipe, Result } from '@cosys/func';
import { Graph, interpret, shortestPath } from '@cosys/graphoidal';

const map = Result.getOrThrow(
  Graph.make({
    nodes: { a: 'Ashton', b: 'Birch', c: 'Combe' },
    edges: { high: ['a', 'b', 12], low: ['b', 'c', 7], ferry: ['a', 'c', 30] },
  }),
);
const km = (road: { label: number }): number => road.label;

pipe(map, shortestPath('a', 'c', km), Maybe.map(interpret(Algebra.sum, km)(map))); // => { type: 'just', value: 19 }
```

## What is in it

| Name                                        | What it is for                                                                     |
| ------------------------------------------- | ---------------------------------------------------------------------------------- |
| `Graph`                                     | directed graphs with labelled nodes and edges, and several edges between two nodes |
| `breadthFirst`, `depthFirst`, `components`  | what can be reached, and what hangs together                                       |
| `shortestPath`                              | the cheapest path, by Dijkstra's method                                            |
| `topological`                               | an order that respects every arrow, or a cycle that rules it out                   |
| `paths`, `pathOf`, `stay`, `interpret`      | the free category on a graph, and meanings for its paths                           |
| `walks`, `walkOf`                           | the free groupoid, where every walk has a way back                                 |
| `categoryLaws`, `groupoidLaws`, `oneObject` | law checks, and a monoid seen as a category                                        |
| `Hypergraph`                                | edges that join any number of nodes, their dual and their Levi graph               |
| `Space`                                     | points, moves and grids                                                            |

Versions 0.0.1 to 0.0.4, from 2021, had a different API. [`CHANGELOG.md`](CHANGELOG.md) has the details.

This package is licensed under the Apache License 2.0 (`LICENSE`).
