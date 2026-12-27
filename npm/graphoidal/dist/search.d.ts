import { Maybe, Result } from '@cosys/func';
import type { Path } from './category.js';
import { type Edge, type Graph, type Id } from './graph.js';
/** The nodes that can be reached, nearest first, beginning with the start. */
export declare const breadthFirst: (start: Id) => ((graph: Graph<unknown, unknown>) => readonly Id[]);
/** The nodes that can be reached, following each way to its end before trying the next. */
export declare const depthFirst: (start: Id) => ((graph: Graph<unknown, unknown>) => readonly Id[]);
/** The nodes in groups that hang together when the arrows' direction is ignored. */
export declare const components: (graph: Graph<unknown, unknown>) => readonly (readonly Id[])[];
/** A route that leads back to its first node, which is listed once. */
export interface Cycle {
    /** The name of the failure. */
    readonly type: 'cycle';
    /** The nodes on the route, in order. */
    readonly nodes: readonly Id[];
}
/** Every node after the ones that point to it, or a cycle that makes that impossible. */
export declare const topological: (graph: Graph<unknown, unknown>) => Result.Result<Cycle, readonly Id[]>;
/**
 * The cheapest path between two nodes, by Dijkstra's method. An edge costs 1 unless `cost` says
 * otherwise. The method is wrong for costs below zero, so one of those throws a `RangeError`.
 */
export declare const shortestPath: <E>(from: Id, to: Id, cost?: (edge: Edge<E>) => number) => (<N>(graph: Graph<N, E>) => Maybe.Maybe<Path>);
