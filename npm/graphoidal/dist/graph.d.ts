import { type Handlers, Result } from '@cosys/func';
/** What names a node or an edge. Nodes and edges are named separately. */
export type Id = string;
/** An arrow from one node to another, with a label. */
export interface Edge<E> {
    /** The node it leaves. */
    readonly from: Id;
    /** The node it leads to. */
    readonly to: Id;
    /** What it carries. */
    readonly label: E;
}
/**
 * A directed graph that never changes; every operation gives a new one. Two nodes may have several
 * edges between them, and an edge may lead back to its own node. Every edge's ends are nodes of the
 * graph, which holds as long as graphs are made with the functions here.
 */
export interface Graph<N, E> {
    /** Each node's label, by id. */
    readonly nodes: ReadonlyMap<Id, N>;
    /** Each edge, by id. */
    readonly edges: ReadonlyMap<Id, Edge<E>>;
}
/** Why an edge or node was refused. */
export type GraphError = {
    readonly type: 'missing-node';
    readonly edge: Id;
    readonly node: Id;
} | {
    readonly type: 'duplicate-edge';
    readonly edge: Id;
};
/** One function for each reason, for use with `matchTag`. */
export type GraphErrorHandlers<B> = Handlers<GraphError, B>;
/** The graph with no nodes and no edges. */
export declare const empty: Graph<never, never>;
/** Adds a node, or gives a new label to one that is there. */
export declare const setNode: <N>(id: Id, label: N) => (<M, E>(graph: Graph<M, E>) => Graph<M | N, E>);
/** Adds an edge between nodes the graph already has. */
export declare const addEdge: <F>(id: Id, edge: Edge<F>) => (<N, E>(graph: Graph<N, E>) => Result.Result<GraphError, Graph<N, E | F>>);
/** Builds a graph in one go from its nodes' labels and its edges, or says what is wrong first. */
export declare const make: <N, E>(parts: {
    readonly nodes: Readonly<Record<Id, N>>;
    readonly edges: Readonly<Record<Id, readonly [from: Id, to: Id, label: E]>>;
}) => Result.Result<GraphError, Graph<N, E>>;
/** Removes an edge and keeps its nodes. */
export declare const removeEdge: (id: Id) => (<N, E>(graph: Graph<N, E>) => Graph<N, E>);
/** Removes a node, and every edge that touches it. */
export declare const removeNode: (id: Id) => (<N, E>(graph: Graph<N, E>) => Graph<N, E>);
/** Changes the nodes' labels and leaves the shape alone. */
export declare const mapNodes: <N, M>(f: (label: N, id: Id) => M) => (<E>(graph: Graph<N, E>) => Graph<M, E>);
/** Changes the edges' labels and leaves the shape alone. */
export declare const mapEdges: <E, F>(f: (label: E, id: Id) => F) => (<N>(graph: Graph<N, E>) => Graph<N, F>);
/** Turns every arrow around. */
export declare const reverse: <N, E>(graph: Graph<N, E>) => Graph<N, E>;
/** The edges that leave a node. A node the graph lacks has none. */
export declare const outgoing: (id: Id) => ((graph: Graph<unknown, unknown>) => readonly Id[]);
/** The edges that arrive at a node. */
export declare const incoming: (id: Id) => ((graph: Graph<unknown, unknown>) => readonly Id[]);
/** The nodes one step ahead, each once. */
export declare const successors: (id: Id) => ((graph: Graph<unknown, unknown>) => readonly Id[]);
/** The nodes one step behind, each once. */
export declare const predecessors: (id: Id) => ((graph: Graph<unknown, unknown>) => readonly Id[]);
