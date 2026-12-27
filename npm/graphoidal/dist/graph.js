import { Maybe, Result } from '@cosys/func';
/** The graph with no nodes and no edges. */
export const empty = {
    nodes: new Map(),
    edges: new Map(),
};
/** Adds a node, or gives a new label to one that is there. */
export const setNode = (id, label) => (graph) => ({
    nodes: new Map(graph.nodes).set(id, label),
    edges: graph.edges,
});
const refusal = (nodes, edges, id, { from, to }) => {
    if (edges.has(id))
        return Maybe.just({ type: 'duplicate-edge', edge: id });
    const missing = [from, to].find((node) => !nodes.has(node));
    return missing === undefined
        ? Maybe.nothing
        : Maybe.just({ type: 'missing-node', edge: id, node: missing });
};
/** Adds an edge between nodes the graph already has. */
export const addEdge = (id, edge) => (graph) => {
    const refused = refusal(graph.nodes, graph.edges, id, edge);
    return refused.type === 'just'
        ? Result.fail(refused.value)
        : Result.pass({
            nodes: graph.nodes,
            edges: new Map(graph.edges).set(id, edge),
        });
};
/** Builds a graph in one go from its nodes' labels and its edges, or says what is wrong first. */
export const make = (parts) => {
    const nodes = new Map(Object.entries(parts.nodes));
    const edges = new Map();
    for (const [id, [from, to, label]] of Object.entries(parts.edges)) {
        const refused = refusal(nodes, edges, id, { from, to, label });
        if (refused.type === 'just')
            return Result.fail(refused.value);
        edges.set(id, { from, to, label });
    }
    return Result.pass({ nodes, edges });
};
/** Removes an edge and keeps its nodes. */
export const removeEdge = (id) => (graph) => ({
    nodes: graph.nodes,
    edges: new Map([...graph.edges].filter(([edge]) => edge !== id)),
});
/** Removes a node, and every edge that touches it. */
export const removeNode = (id) => (graph) => ({
    nodes: new Map([...graph.nodes].filter(([node]) => node !== id)),
    edges: new Map([...graph.edges].filter(([, e]) => e.from !== id && e.to !== id)),
});
/** Changes the nodes' labels and leaves the shape alone. */
export const mapNodes = (f) => (graph) => ({
    nodes: new Map([...graph.nodes].map(([id, label]) => [id, f(label, id)])),
    edges: graph.edges,
});
/** Changes the edges' labels and leaves the shape alone. */
export const mapEdges = (f) => (graph) => ({
    nodes: graph.nodes,
    edges: new Map([...graph.edges].map(([id, e]) => [id, { ...e, label: f(e.label, id) }])),
});
/** Turns every arrow around. */
export const reverse = (graph) => ({
    nodes: graph.nodes,
    edges: new Map([...graph.edges].map(([id, e]) => [id, { ...e, from: e.to, to: e.from }])),
});
/** Each graph's edges by node, worked out once. A graph never changes, so neither does this. */
const known = new WeakMap();
const adjacency = (graph) => {
    const before = known.get(graph);
    if (before)
        return before;
    const blank = () => new Map([...graph.nodes.keys()].map((id) => [id, []]));
    const now = { out: blank(), in: blank() };
    for (const [id, { from, to }] of graph.edges) {
        now.out.get(from)?.push(id);
        now.in.get(to)?.push(id);
    }
    known.set(graph, now);
    return now;
};
/** The edges that leave a node. A node the graph lacks has none. */
export const outgoing = (id) => (graph) => adjacency(graph).out.get(id) ?? [];
/** The edges that arrive at a node. */
export const incoming = (id) => (graph) => adjacency(graph).in.get(id) ?? [];
const ends = (graph, ids, end) => [...new Set(ids.flatMap((id) => graph.edges.get(id)?.[end] ?? []))];
/** The nodes one step ahead, each once. */
export const successors = (id) => (graph) => ends(graph, outgoing(id)(graph), 'to');
/** The nodes one step behind, each once. */
export const predecessors = (id) => (graph) => ends(graph, incoming(id)(graph), 'from');
