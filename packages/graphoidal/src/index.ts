/**
 * Graphs, hypergraphs, and the categories they generate, as values that never change. Built on
 * `@cosys/func`, with no other dependency. The `tutorial` folder starts from three towns on a map.
 *
 * ```ts
 * import { Result } from '@cosys/func';
 * import { Graph, shortestPath } from '@cosys/graphoidal';
 *
 * const map = Result.getOrThrow(
 *   Graph.make({ nodes: { a: 'A', b: 'B' }, edges: { road: ['a', 'b', 12] } }),
 * );
 * shortestPath('a', 'b')(map); // just the path along `road`
 * ```
 *
 * @module
 */
/** Directed graphs with labelled nodes and edges: making, changing and reading them. */
export * as Graph from './graph.ts';
/** Edges that join any number of nodes, their dual and their Levi graph. */
export * as Hypergraph from './hypergraph.ts';
/** Points, moves and grids. */
export * as Space from './space.ts';
export type { Edge, Id } from './graph.ts';
export {
  type Category,
  categoryLaws,
  type Groupoid,
  groupoidLaws,
  interpret,
  oneObject,
  type Path,
  pathOf,
  paths,
  type Step,
  stay,
  type Walk,
  walkOf,
  walks,
} from './category.ts';
export {
  breadthFirst,
  components,
  type Cycle,
  depthFirst,
  shortestPath,
  topological,
} from './search.ts';
