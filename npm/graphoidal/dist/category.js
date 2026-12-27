import { Laws, Maybe } from '@cosys/func';
/** The path that stays where it is. */
export const stay = (node) => ({ from: node, to: node, edges: [] });
/**
 * The free category on a graph: its things are the nodes, its arrows are the paths. The graph
 * gives the single steps, and this adds every way of following one after another.
 */
export const paths = {
    from: (p) => p.from,
    to: (p) => p.to,
    identity: stay,
    andThen: (f, g) => f.to === g.from
        ? Maybe.just({ from: f.from, to: g.to, edges: [...f.edges, ...g.edges] })
        : Maybe.nothing,
};
/** The path from `start` along these edges, if each one begins where the last one ended. */
export const pathOf = (start, edges) => (graph) => {
    if (!graph.nodes.has(start))
        return Maybe.nothing;
    let to = start;
    for (const id of edges) {
        const edge = graph.edges.get(id);
        if (!edge || edge.from !== to)
            return Maybe.nothing;
        to = edge.to;
    }
    return Maybe.just({ from: start, to, edges });
};
/**
 * Gives a path a meaning: choose one for each edge and a monoid to combine them. The answer respects
 * composition, so the meaning of a whole path is the meanings of its parts, combined.
 */
export const interpret = (monoid, meaning) => (graph) => (path) => path.edges.reduce((total, id) => {
    const edge = graph.edges.get(id);
    if (!edge)
        throw new RangeError(`interpret: the graph has no edge ${id}`);
    return monoid.combine(total, meaning(edge));
}, monoid.empty);
/** A path, as a walk that never turns back. */
export const walkOf = ({ from, to, edges }) => ({
    from,
    to,
    steps: edges.map((edge) => ({ edge, forward: true })),
});
/** Drops steps that cancel where two reduced walks meet. */
const join = (a, b) => {
    let undone = 0;
    while (undone < a.length && undone < b.length) {
        const last = a[a.length - 1 - undone];
        const next = b[undone];
        if (last?.edge !== next?.edge || last?.forward === next?.forward)
            break;
        undone += 1;
    }
    return [...a.slice(0, a.length - undone), ...b.slice(undone)];
};
/** The free groupoid on a graph: its arrows are walks, and walking back undoes one. */
export const walks = {
    from: (w) => w.from,
    to: (w) => w.to,
    identity: (node) => ({ from: node, to: node, steps: [] }),
    andThen: (f, g) => f.to === g.from
        ? Maybe.just({ from: f.from, to: g.to, steps: join(f.steps, g.steps) })
        : Maybe.nothing,
    inverse: ({ from, to, steps }) => ({
        from: to,
        to: from,
        steps: steps.map(({ edge, forward }) => ({ edge, forward: !forward })).reverse(),
    }),
};
/** A monoid is a category with a single thing, whose arrows are the monoid's values. */
export const oneObject = (monoid) => ({
    from: () => null,
    to: () => null,
    identity: () => monoid.empty,
    andThen: (f, g) => Maybe.just(monoid.combine(f, g)),
});
/** Tries the laws of a category on every sample, and on every triple of them that composes. */
export const categoryLaws = (C, samples) => [
    ...samples.flatMap((f) => [
        ...Laws.check('left identity', [f], C.andThen(C.identity(C.from(f)), f), Maybe.just(f)),
        ...Laws.check('right identity', [f], C.andThen(f, C.identity(C.to(f))), Maybe.just(f)),
    ]),
    ...samples.flatMap((f) => samples.flatMap((g) => samples.flatMap((h) => Laws.check('associativity', [f, g, h], Maybe.flatMap((fg) => C.andThen(fg, h))(C.andThen(f, g)), Maybe.flatMap((gh) => C.andThen(f, gh))(C.andThen(g, h)))))),
];
/** The laws of a category, and that every arrow and its inverse come to nothing. */
export const groupoidLaws = (G, samples) => [
    ...categoryLaws(G, samples),
    ...samples.flatMap((f) => [
        ...Laws.check('right inverse', [f], G.andThen(f, G.inverse(f)), Maybe.just(G.identity(G.from(f)))),
        ...Laws.check('left inverse', [f], G.andThen(G.inverse(f), f), Maybe.just(G.identity(G.to(f)))),
    ]),
];
