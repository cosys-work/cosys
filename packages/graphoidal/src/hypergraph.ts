import { Result } from '@cosys/func';

import type { Edge, Graph, Id } from './graph.ts';

/** An edge that joins any number of nodes at once, in no order. */
export interface HyperEdge<E> {
  /** The nodes it joins. */
  readonly members: ReadonlySet<Id>;
  /** What it carries. */
  readonly label: E;
}

/** Nodes, and edges that may each join any number of them: people and the groups they are in. */
export interface Hypergraph<N, E> {
  /** Each node's label, by id. */
  readonly nodes: ReadonlyMap<Id, N>;
  /** Each hyperedge, by id. */
  readonly edges: ReadonlyMap<Id, HyperEdge<E>>;
}

/** A hyperedge names a node the hypergraph does not have. */
export interface MissingMember {
  /** The name of the failure. */
  readonly type: 'missing-node';
  /** The hyperedge that names the node. */
  readonly edge: Id;
  /** The node that is not there. */
  readonly node: Id;
}

/** Builds a hypergraph from its nodes' labels and its edges' members, or names the member it lacks. */
export const make = <N, E>(parts: {
  readonly nodes: Readonly<Record<Id, N>>;
  readonly edges: Readonly<Record<Id, readonly [members: Iterable<Id>, label: E]>>;
}): Result.Result<MissingMember, Hypergraph<N, E>> => {
  const nodes = new Map(Object.entries(parts.nodes));
  const edges = new Map<Id, HyperEdge<E>>();
  for (const [id, [names, label]] of Object.entries(parts.edges)) {
    const members = new Set(names);
    for (const node of members)
      if (!nodes.has(node)) return Result.fail({ type: 'missing-node', edge: id, node });
    edges.set(id, { members, label });
  }
  return Result.pass({ nodes, edges });
};

/** The hyperedges a node belongs to. */
export const memberships =
  (node: Id): ((h: Hypergraph<unknown, unknown>) => readonly Id[]) =>
  (h) =>
    [...h.edges].filter(([, e]) => e.members.has(node)).map(([id]) => id);

/** Swaps nodes and edges: people in groups become groups of people. Doing it twice undoes it. */
export const dual = <N, E>(h: Hypergraph<N, E>): Hypergraph<E, N> => {
  const members = new Map([...h.nodes.keys()].map((id) => [id, new Set<Id>()]));
  for (const [edge, e] of h.edges) for (const node of e.members) members.get(node)?.add(edge);
  return {
    nodes: new Map([...h.edges].map(([id, e]) => [id, e.label])),
    edges: new Map(
      [...h.nodes].map(([id, label]) => [id, { members: members.get(id) ?? new Set<Id>(), label }]),
    ),
  };
};

/** A node of a Levi graph stands for a node or for an edge of the hypergraph it came from. */
export type LeviNode<N, E> =
  | { readonly type: 'node'; readonly id: Id; readonly label: N }
  | { readonly type: 'edge'; readonly id: Id; readonly label: E };

/**
 * The hypergraph as an ordinary graph: one node for each node, one for each hyperedge, and an arrow
 * from every member to the hyperedge it is in. Everything that works on graphs then works on it.
 * The graph's ids are `node:` or `edge:` and the old id, so the two kinds cannot be confused.
 */
export const levi = <N, E>(h: Hypergraph<N, E>): Graph<LeviNode<N, E>, null> => ({
  nodes: new Map<Id, LeviNode<N, E>>([
    ...[...h.nodes].map(([id, label]) => [`node:${id}`, { type: 'node', id, label }] as const),
    ...[...h.edges].map(([id, e]) => [`edge:${id}`, { type: 'edge', id, label: e.label }] as const),
  ]),
  edges: new Map<Id, Edge<null>>(
    [...h.edges].flatMap(([id, e]) =>
      [...e.members].map((node) => [
        JSON.stringify([node, id]),
        { from: `node:${node}`, to: `edge:${id}`, label: null },
      ]),
    ),
  ),
});
