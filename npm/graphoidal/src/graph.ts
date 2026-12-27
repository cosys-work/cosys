import { type Handlers, Maybe, Result } from '@cosys/func';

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
export type GraphError =
  | { readonly type: 'missing-node'; readonly edge: Id; readonly node: Id }
  | { readonly type: 'duplicate-edge'; readonly edge: Id };

/** One function for each reason, for use with `matchTag`. */
export type GraphErrorHandlers<B> = Handlers<GraphError, B>;

/** The graph with no nodes and no edges. */
export const empty: Graph<never, never> = {
  nodes: new Map<Id, never>(),
  edges: new Map<Id, never>(),
};

/** Adds a node, or gives a new label to one that is there. */
export const setNode =
  <N>(id: Id, label: N): (<M, E>(graph: Graph<M, E>) => Graph<M | N, E>) =>
  <M, E>(graph: Graph<M, E>) => ({
    nodes: new Map<Id, M | N>(graph.nodes).set(id, label),
    edges: graph.edges,
  });

const refusal = (
  nodes: ReadonlyMap<Id, unknown>,
  edges: ReadonlyMap<Id, unknown>,
  id: Id,
  { from, to }: Edge<unknown>,
): Maybe.Maybe<GraphError> => {
  if (edges.has(id)) return Maybe.just({ type: 'duplicate-edge', edge: id });
  const missing = [from, to].find((node) => !nodes.has(node));
  return missing === undefined
    ? Maybe.nothing
    : Maybe.just({ type: 'missing-node', edge: id, node: missing });
};

/** Adds an edge between nodes the graph already has. */
export const addEdge =
  <F>(
    id: Id,
    edge: Edge<F>,
  ): (<N, E>(graph: Graph<N, E>) => Result.Result<GraphError, Graph<N, E | F>>) =>
  <N, E>(graph: Graph<N, E>) => {
    const refused = refusal(graph.nodes, graph.edges, id, edge);
    return refused.type === 'just'
      ? Result.fail(refused.value)
      : Result.pass({
          nodes: graph.nodes,
          edges: new Map<Id, Edge<E | F>>(graph.edges).set(id, edge),
        });
  };

/** Builds a graph in one go from its nodes' labels and its edges, or says what is wrong first. */
export const make = <N, E>(parts: {
  readonly nodes: Readonly<Record<Id, N>>;
  readonly edges: Readonly<Record<Id, readonly [from: Id, to: Id, label: E]>>;
}): Result.Result<GraphError, Graph<N, E>> => {
  const nodes = new Map(Object.entries(parts.nodes));
  const edges = new Map<Id, Edge<E>>();
  for (const [id, [from, to, label]] of Object.entries(parts.edges)) {
    const refused = refusal(nodes, edges, id, { from, to, label });
    if (refused.type === 'just') return Result.fail(refused.value);
    edges.set(id, { from, to, label });
  }
  return Result.pass({ nodes, edges });
};

/** Removes an edge and keeps its nodes. */
export const removeEdge =
  (id: Id): (<N, E>(graph: Graph<N, E>) => Graph<N, E>) =>
  (graph) => ({
    nodes: graph.nodes,
    edges: new Map([...graph.edges].filter(([edge]) => edge !== id)),
  });

/** Removes a node, and every edge that touches it. */
export const removeNode =
  (id: Id): (<N, E>(graph: Graph<N, E>) => Graph<N, E>) =>
  (graph) => ({
    nodes: new Map([...graph.nodes].filter(([node]) => node !== id)),
    edges: new Map([...graph.edges].filter(([, e]) => e.from !== id && e.to !== id)),
  });

/** Changes the nodes' labels and leaves the shape alone. */
export const mapNodes =
  <N, M>(f: (label: N, id: Id) => M): (<E>(graph: Graph<N, E>) => Graph<M, E>) =>
  (graph) => ({
    nodes: new Map([...graph.nodes].map(([id, label]) => [id, f(label, id)])),
    edges: graph.edges,
  });

/** Changes the edges' labels and leaves the shape alone. */
export const mapEdges =
  <E, F>(f: (label: E, id: Id) => F): (<N>(graph: Graph<N, E>) => Graph<N, F>) =>
  (graph) => ({
    nodes: graph.nodes,
    edges: new Map([...graph.edges].map(([id, e]) => [id, { ...e, label: f(e.label, id) }])),
  });

/** Turns every arrow around. */
export const reverse = <N, E>(graph: Graph<N, E>): Graph<N, E> => ({
  nodes: graph.nodes,
  edges: new Map([...graph.edges].map(([id, e]) => [id, { ...e, from: e.to, to: e.from }])),
});

interface Adjacency {
  readonly out: ReadonlyMap<Id, readonly Id[]>;
  readonly in: ReadonlyMap<Id, readonly Id[]>;
}

/** Each graph's edges by node, worked out once. A graph never changes, so neither does this. */
const known = new WeakMap<object, Adjacency>();

const adjacency = (graph: Graph<unknown, unknown>): Adjacency => {
  const before = known.get(graph);
  if (before) return before;
  const blank = (): Map<Id, Id[]> => new Map([...graph.nodes.keys()].map((id) => [id, []]));
  const now = { out: blank(), in: blank() };
  for (const [id, { from, to }] of graph.edges) {
    now.out.get(from)?.push(id);
    now.in.get(to)?.push(id);
  }
  known.set(graph, now);
  return now;
};

/** The edges that leave a node. A node the graph lacks has none. */
export const outgoing =
  (id: Id): ((graph: Graph<unknown, unknown>) => readonly Id[]) =>
  (graph) =>
    adjacency(graph).out.get(id) ?? [];

/** The edges that arrive at a node. */
export const incoming =
  (id: Id): ((graph: Graph<unknown, unknown>) => readonly Id[]) =>
  (graph) =>
    adjacency(graph).in.get(id) ?? [];

const ends = (
  graph: Graph<unknown, unknown>,
  ids: readonly Id[],
  end: 'from' | 'to',
): readonly Id[] => [...new Set(ids.flatMap((id) => graph.edges.get(id)?.[end] ?? []))];

/** The nodes one step ahead, each once. */
export const successors =
  (id: Id): ((graph: Graph<unknown, unknown>) => readonly Id[]) =>
  (graph) =>
    ends(graph, outgoing(id)(graph), 'to');

/** The nodes one step behind, each once. */
export const predecessors =
  (id: Id): ((graph: Graph<unknown, unknown>) => readonly Id[]) =>
  (graph) =>
    ends(graph, incoming(id)(graph), 'from');
