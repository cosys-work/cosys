import { Maybe, Result } from '@cosys/func';
import { incoming, outgoing, predecessors, successors, } from './graph.js';
/** The nodes that can be reached, nearest first, beginning with the start. */
export const breadthFirst = (start) => (graph) => {
    if (!graph.nodes.has(start))
        return [];
    // A set can be added to while it is read, so it is the queue as well as the answer.
    const seen = new Set([start]);
    for (const node of seen)
        for (const next of successors(node)(graph))
            seen.add(next);
    return [...seen];
};
/** The nodes that can be reached, following each way to its end before trying the next. */
export const depthFirst = (start) => (graph) => {
    const seen = new Set();
    const stack = graph.nodes.has(start) ? [start] : [];
    for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
        if (seen.has(node))
            continue;
        seen.add(node);
        stack.push(...[...successors(node)(graph)].reverse());
    }
    return [...seen];
};
/** The nodes in groups that hang together when the arrows' direction is ignored. */
export const components = (graph) => {
    const placed = new Set();
    const groups = [];
    for (const start of graph.nodes.keys()) {
        if (placed.has(start))
            continue;
        const group = new Set([start]);
        for (const node of group)
            for (const next of [...successors(node)(graph), ...predecessors(node)(graph)])
                group.add(next);
        for (const node of group)
            placed.add(node);
        groups.push([...group]);
    }
    return groups;
};
/** Every node after the ones that point to it, or a cycle that makes that impossible. */
export const topological = (graph) => {
    const waiting = new Map([...graph.nodes.keys()].map((id) => [id, incoming(id)(graph).length]));
    const order = [...waiting].filter(([, count]) => count === 0).map(([id]) => id);
    for (const node of order) {
        waiting.delete(node);
        for (const id of outgoing(node)(graph)) {
            const to = graph.edges.get(id).to;
            const left = (waiting.get(to) ?? 0) - 1;
            waiting.set(to, left);
            if (left === 0)
                order.push(to);
        }
    }
    const [stuck] = waiting.keys();
    if (stuck === undefined)
        return Result.pass(order);
    // Every node still waiting has one behind it that waits too, so walking back must repeat.
    const back = [];
    let node = stuck;
    while (!back.includes(node)) {
        back.push(node);
        node = predecessors(node)(graph).find((id) => waiting.has(id));
    }
    return Result.fail({ type: 'cycle', nodes: back.slice(back.indexOf(node)).reverse() });
};
/** A binary heap: the cheapest entry is always first. */
const push = (heap, entry) => {
    let i = heap.push(entry) - 1;
    while (i > 0) {
        const parent = (i - 1) >> 1;
        if (heap[parent][0] <= entry[0])
            break;
        heap[i] = heap[parent];
        i = parent;
    }
    heap[i] = entry;
};
const pop = (heap) => {
    const top = heap[0];
    const entry = heap.pop();
    if (entry === undefined || heap.length === 0)
        return top;
    let i = 0;
    for (;;) {
        let child = 2 * i + 1;
        if (child >= heap.length)
            break;
        if (child + 1 < heap.length && heap[child + 1][0] < heap[child][0])
            child += 1;
        if (heap[child][0] >= entry[0])
            break;
        heap[i] = heap[child];
        i = child;
    }
    heap[i] = entry;
    return top;
};
/**
 * The cheapest path between two nodes, by Dijkstra's method. An edge costs 1 unless `cost` says
 * otherwise. The method is wrong for costs below zero, so one of those throws a `RangeError`.
 */
export const shortestPath = (from, to, cost = () => 1) => (graph) => {
    if (!graph.nodes.has(from) || !graph.nodes.has(to))
        return Maybe.nothing;
    const best = new Map([[from, 0]]);
    const cameBy = new Map();
    const done = new Set();
    const heap = [[0, from]];
    for (let entry = pop(heap); entry !== undefined && entry[1] !== to; entry = pop(heap)) {
        const [soFar, node] = entry;
        if (done.has(node))
            continue;
        done.add(node);
        for (const id of outgoing(node)(graph)) {
            const edge = graph.edges.get(id);
            const step = cost(edge);
            if (!(step >= 0))
                throw new RangeError(`shortestPath: edge ${id} costs ${step}`);
            const total = soFar + step;
            if (total >= (best.get(edge.to) ?? Infinity))
                continue;
            best.set(edge.to, total);
            cameBy.set(edge.to, id);
            push(heap, [total, edge.to]);
        }
    }
    if (!best.has(to))
        return Maybe.nothing;
    const edges = [];
    for (let node = to; node !== from;) {
        const id = cameBy.get(node);
        edges.push(id);
        node = graph.edges.get(id).from;
    }
    return Maybe.just({ from, to, edges: edges.reverse() });
};
