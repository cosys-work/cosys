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
export * as Graph from './graph.js';
/** Edges that join any number of nodes, their dual and their Levi graph. */
export * as Hypergraph from './hypergraph.js';
/** Points, moves and grids. */
export * as Space from './space.js';
export { categoryLaws, groupoidLaws, interpret, oneObject, pathOf, paths, stay, walkOf, walks, } from './category.js';
export { breadthFirst, components, depthFirst, shortestPath, topological, } from './search.js';
