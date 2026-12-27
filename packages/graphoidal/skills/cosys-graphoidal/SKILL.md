---
name: cosys-graphoidal
description: Build and search graphs and hypergraphs with @cosys/graphoidal, immutable values on top of @cosys/func. Use when ordering tasks by dependency, finding a cycle, a shortest path or connected groups, folding a value along a path, modelling edges that join many nodes, or teaching categories with working code.
---

# @cosys/graphoidal

Functions take the graph last. Building one gives a `Result`, because an edge may name a missing node.

```ts
import { Algebra, Maybe, pipe, Result } from '@cosys/func';
import {
  Graph,
  Hypergraph,
  interpret,
  shortestPath,
  topological,
  walkOf,
  walks,
} from '@cosys/graphoidal';

const tasks = Result.getOrThrow(
  Graph.make({
    nodes: { dig: 3, pour: 1, build: 9 },
    edges: { first: ['dig', 'pour', 0], dry: ['pour', 'build', 7] },
  }),
);

topological(tasks); // => { type: 'pass', value: ['dig', 'pour', 'build'] }
Graph.addEdge('x', { from: 'dig', to: 'paint', label: 0 })(tasks);
// => { type: 'fail', error: { type: 'missing-node', edge: 'x', node: 'paint' } }
```

`shortestPath` gives a path as edge ids. `interpret` folds a monoid along it:

```ts
const days = (edge: { label: number }): number => edge.label;
const found = shortestPath('dig', 'build', days)(tasks);

pipe(found, Maybe.map(interpret(Algebra.sum, days)(tasks))); // => { type: 'just', value: 7 }
```

Walks can go against the arrows, and cancel when they turn back. Hyperedges join any number of nodes:

```ts
const out = walkOf({ from: 'dig', to: 'pour', edges: ['first'] });
walks.andThen(out, walks.inverse(out)); // => { type: 'just', value: { from: 'dig', to: 'dig', steps: [] } }

const teams = Result.getOrThrow(
  Hypergraph.make({ nodes: { ana: 1, bo: 2 }, edges: { red: [['ana', 'bo'], 'Red'] } }),
);
Hypergraph.memberships('bo')(teams); // => ['red']
```

## Rules

- Make graphs with `Graph.make`, `setNode` and `addEdge`. A graph written by hand skips the check on its ends.
- Never change a graph's maps. The neighbours of each node are worked out once and remembered.
- To add several edges, prefer one `make`. Each `addEdge` copies the edge map.
- Costs for `shortestPath` must be 0 or more; others throw a `RangeError`.
- In `make`, ids that look like whole numbers are listed first, as in any JavaScript object.
- Compare graphs with `equals` from `@cosys/func`.

More: [README](../../README.md) and the [tutorial](../../tutorial/README.md).
