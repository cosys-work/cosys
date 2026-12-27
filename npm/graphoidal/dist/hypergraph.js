import { Result } from '@cosys/func';
/** Builds a hypergraph from its nodes' labels and its edges' members, or names the member it lacks. */
export const make = (parts) => {
    const nodes = new Map(Object.entries(parts.nodes));
    const edges = new Map();
    for (const [id, [names, label]] of Object.entries(parts.edges)) {
        const members = new Set(names);
        for (const node of members)
            if (!nodes.has(node))
                return Result.fail({ type: 'missing-node', edge: id, node });
        edges.set(id, { members, label });
    }
    return Result.pass({ nodes, edges });
};
/** The hyperedges a node belongs to. */
export const memberships = (node) => (h) => [...h.edges].filter(([, e]) => e.members.has(node)).map(([id]) => id);
/** Swaps nodes and edges: people in groups become groups of people. Doing it twice undoes it. */
export const dual = (h) => {
    const members = new Map([...h.nodes.keys()].map((id) => [id, new Set()]));
    for (const [edge, e] of h.edges)
        for (const node of e.members)
            members.get(node)?.add(edge);
    return {
        nodes: new Map([...h.edges].map(([id, e]) => [id, e.label])),
        edges: new Map([...h.nodes].map(([id, label]) => [id, { members: members.get(id) ?? new Set(), label }])),
    };
};
/**
 * The hypergraph as an ordinary graph: one node for each node, one for each hyperedge, and an arrow
 * from every member to the hyperedge it is in. Everything that works on graphs then works on it.
 * The graph's ids are `node:` or `edge:` and the old id, so the two kinds cannot be confused.
 */
export const levi = (h) => ({
    nodes: new Map([
        ...[...h.nodes].map(([id, label]) => [`node:${id}`, { type: 'node', id, label }]),
        ...[...h.edges].map(([id, e]) => [`edge:${id}`, { type: 'edge', id, label: e.label }]),
    ]),
    edges: new Map([...h.edges].flatMap(([id, e]) => [...e.members].map((node) => [
        JSON.stringify([node, id]),
        { from: `node:${node}`, to: `edge:${id}`, label: null },
    ]))),
});
