/**
 * Which records lead to which. Every record names others by role, so a log is a graph, and a graph
 * engine can follow it. Such an engine gets each record's id, its kind and its links, and nothing of what a
 * record says or whose it is. So a sealed log can be followed as it is, and a redaction, which leaves
 * the links standing, takes nothing out of the graph.
 *
 * What can be reached only grows with the log, so every answer here is settled.
 *
 * @module
 */
const textOf = ({ from, role, to }) => JSON.stringify([from, role, to]);
/** Each link once, in one order, whichever engine gave them. */
export function inOrder(links) {
    const byText = new Map(links.map(({ from, role, to }) => {
        const link = { from, role, to };
        return [textOf(link), link];
    }));
    return [...byText].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, link]) => link);
}
/** A graph in memory, for a log whose links fit there, and to hold another engine to. */
export function memoryGraph() {
    const tiles = new Set();
    const ends = { out: new Map(), in: new Map() };
    const known = new Set();
    const step = (ids, { way, roles }) => [...ids].flatMap((id) => (ends[way].get(id) ?? []).filter((x) => !roles || roles.includes(x.role)));
    return {
        taken: async () => new Set(tiles),
        take: async (tile, _, links) => {
            tiles.add(tile);
            for (const link of links) {
                const text = textOf(link);
                if (known.has(text))
                    continue;
                known.add(text);
                for (const [map, end] of [
                    [ends.out, link.from],
                    [ends.in, link.to],
                ])
                    if (!map.get(end)?.push(link))
                        map.set(end, [link]);
            }
        },
        links: async (q) => inOrder(step(new Set(q.ids), q)),
        reach: async (q) => {
            const seen = new Set();
            let next = [...new Set(q.ids)];
            while (next.length > 0) {
                const found = step(next, q).map((x) => (q.way === 'out' ? x.to : x.from));
                next = [...new Set(found)].filter((id) => !seen.has(id));
                for (const id of next)
                    seen.add(id);
            }
            return [...seen].sort();
        },
    };
}
const settled = (value) => ({
    standing: 'settled',
    value,
    redacted: [],
    moved: [],
});
/**
 * Asks a graph engine about a log, after giving it what the log has and it lacks. To ask about an earlier point,
 * give it `await log.asOf(point)` and an empty graph.
 */
export class LogGraph {
    log;
    graph;
    concepts;
    seen = null;
    /** With `concepts`, only their records are followed. Use a graph of its own for each such choice. */
    constructor(options) {
        this.log = options.log;
        this.graph = options.graph;
        this.concepts = options.concepts;
    }
    /** Gives the engine every tile it lacks. It can stop halfway, and every question does it first. */
    async follow() {
        this.seen ??= new Set(await this.graph.taken());
        for await (const { tile, rows } of this.log.unread(this.seen, this.concepts)) {
            const idAt = (at) => tile.ids[at];
            await this.graph.take(tile.id, rows.map((at) => ({ id: idAt(at), kind: tile.concept })), inOrder(rows.flatMap((at) => tile.refs(at).map(({ role, target }) => ({ from: idAt(at), role, to: target })))));
            this.seen.add(tile.id);
        }
    }
    /** The links of these records, one step out or in. */
    async links(q) {
        await this.follow();
        return settled(await this.graph.links(q));
    }
    /** Every record that can be reached from these. */
    async reach(q) {
        await this.follow();
        return settled(await this.graph.reach(q));
    }
    /**
     * Why a record is so, or with `way: 'in'` what it affects: every link on every path from it. For
     * records made from others, give the role `MADE_FROM`.
     */
    async lineage(q) {
        await this.follow();
        const ids = [...new Set([...q.ids, ...(await this.graph.reach(q))])];
        return settled(await this.graph.links({ ...q, ids }));
    }
}
