/**
 * Where links lead, and at what worth. A link is a cell of a sparse array: its row is where it starts, its column where it
 * ends. To go one step is to contract what was found so far with that array, and to go all the way is to do it until
 * nothing changes. Which `Ring` the contraction uses is the question: what can be reached, how far it is, or which
 * records say so.
 *
 * @module
 */
import { amongNow, standing, superseded, together, without, asHeld, } from './answer.js';
import { MAX_MIN, MIN_SUM, SUM_PRODUCT } from './arrays.js';
import { existing, shown } from './table.js';
import { brought, isKept, rowsOfEach } from './views.js';
/** Whether there is a path. */
export const REACHED = {
    ring: { zero: false, one: true, plus: (a, b) => a || b, times: (a, b) => a && b },
    of: () => true,
    settles: true,
};
/** The length of the shortest path, which a later link can only make less. */
export const SHORTEST = { ring: MIN_SUM, of: (x) => x.weight, settles: true };
/** The narrowest link of the widest path, which a later link can only make more. */
export const WIDEST = { ring: MAX_MIN, of: (x) => x.weight, settles: true };
/** The products of the weights along each path, added up. Without weights, how many paths there are. No path may go round. */
export const TOTAL = { ring: SUM_PRODUCT, of: (x) => x.weight };
const before = (a, b) => {
    if (a.length !== b.length)
        return a.length < b.length;
    if (a.records.length !== b.records.length)
        return a.records.length < b.records.length;
    const at = a.records.findIndex((x, i) => x !== b.records[i]);
    return at >= 0 && a.records[at] < b.records[at];
};
/** A shortest path itself. Of two as long it is the one with fewer links, then the one whose records come first, on every device. */
export const ROUTE = {
    ring: {
        zero: null,
        one: { length: 0, records: [] },
        plus: (a, b) => (a && b ? (before(b, a) ? b : a) : (a ?? b)),
        times: (a, b) => a && b && { length: a.length + b.length, records: [...a.records, ...b.records] },
    },
    of: (x) => ({ length: x.weight, records: [x.record] }),
};
const MOST_WAYS = 1000;
/** Without those that hold another whole, each once and in one order. */
function least(all) {
    const out = [];
    const inOrder = [...all].sort((a, b) => a.length - b.length || (a.join('\n') < b.join('\n') ? -1 : 1));
    for (const x of inOrder) {
        const has = new Set(x);
        if (!out.some((y) => y.every((id) => has.has(id))))
            out.push(x);
    }
    if (out.length > MOST_WAYS)
        throw new Error(`there are more than ${MOST_WAYS} ways; ask for the ROUTE, or for fewer links`);
    return out;
}
/**
 * Why a place is reached: every least set of records that is enough by itself. A place stays reached as long as one of its sets
 * is held whole. There can be very many, so it is for a few links, and it throws above a thousand.
 */
export const WHY = {
    ring: {
        zero: [],
        one: [[]],
        plus: (a, b) => (a.length === 0 ? b : b.length === 0 ? a : least([...a, ...b])),
        times: (a, b) => least(a.flatMap((x) => b.map((y) => [...new Set([...x, ...y])].sort()))),
        same: (a, b) => a.length === b.length && a.every((x, i) => x.join('\n') === b[i]?.join('\n')),
    },
    of: (x) => [[x.record]],
};
const kept = new WeakMap();
function endsOf(tile, path, at) {
    if (path === '@ref')
        return tile.refs(at).map((x) => x.target);
    if (path.startsWith('@ref.'))
        return tile.refs(at).flatMap((x) => (x.role === path.slice(5) ? [x.target] : []));
    const end = shown(tile.value(path, at), 'text');
    return end === null ? [] : [end];
}
function made(tile, { each, from, to, weight }) {
    const out = [];
    const idOf = (at) => tile.ids[at];
    if (!each) {
        for (let at = 0; at < tile.count; at++) {
            const w = weight === undefined ? 1 : shown(tile.value(weight, at), 'real');
            if (w === null)
                continue;
            const ends = [...new Set(endsOf(tile, to, at))];
            for (const a of new Set(endsOf(tile, from, at)))
                for (const b of ends)
                    out.push({ at, record: idOf(at), from: a, to: b, weight: w });
        }
        return out;
    }
    const rows = rowsOfEach(tile, each);
    const [a, b] = [from, to].map((path) => rows.cell({ path, type: 'text' }));
    const w = weight === undefined ? () => 1 : rows.cell({ path: weight, type: 'real' });
    for (let at = 0, row = 0; at < tile.count; at++)
        for (; row < rows.ends[at]; row++) {
            const link = { from: a(row), to: b(row), weight: w(row) };
            if (link.from !== null && link.to !== null && link.weight !== null)
                out.push({ at, record: idOf(at), ...link });
        }
    return out;
}
function linksOf(tile, links) {
    let byLinks = kept.get(tile);
    if (!byLinks)
        kept.set(tile, (byLinks = new Map()));
    const { each, from, to, weight } = links;
    const key = JSON.stringify([each ?? null, from, to, weight ?? null]);
    let all = byLinks.get(key);
    if (!all)
        byLinks.set(key, (all = made(tile, links)));
    return all;
}
async function partsFor(log, links, q) {
    const { concept, each, from, to, weight } = links;
    const { asOf, current } = q;
    let parts = await amongNow(log, concept, asOf === undefined ? {} : { asOf });
    // What a redaction leaves can still be followed.
    if ([from, to, weight ?? '@id'].every((path) => isKept(path, each)))
        parts = parts.map(existing);
    if (current)
        parts = without(parts, await superseded(log, concept, asOf));
    await brought(parts, each, links.pieces);
    return parts;
}
/**
 * What every place that can be reached is worth. The places it starts from are among them, at the worth of a path with no links.
 * It throws when a path that goes round makes the worth better at each turn, as with a length below zero.
 */
export async function paths(log, q) {
    const { ring, of, settles = false } = q.worth;
    const same = ring.same ?? ((a, b) => a === b);
    const read = [];
    const array = new Map();
    for (const links of [q.along].flat()) {
        const parts = await partsFor(log, links, q);
        read.push(...parts);
        for (const { tile, rows } of parts) {
            const here = rows.length === tile.count ? null : new Set(rows);
            for (const link of linksOf(tile, links)) {
                if (here && !here.has(link.at))
                    continue;
                const row = array.get(link.from);
                if (row)
                    row.push(link);
                else
                    array.set(link.from, [link]);
            }
        }
    }
    const sorted = new Set();
    const from = (place) => {
        const row = array.get(place) ?? [];
        // Numbers are added in one order, so devices that hold the same records get the same digits.
        if (!sorted.has(place))
            row.sort((a, b) => a.record < b.record ? -1 : a.record > b.record ? 1 : a.to < b.to ? -1 : 1);
        sorted.add(place);
        return row;
    };
    const worth = new Map([q.from].flat().map((id) => [id, ring.one]));
    let last = new Map(worth);
    for (let step = 0; last.size > 0 && step < (q.most ?? Infinity); step++) {
        // A path that visits no place twice has fewer links than there are places.
        if (q.most === undefined && step >= worth.size)
            throw new Error('a path goes round, and is worth more at each turn');
        const next = new Map();
        for (const place of [...last.keys()].sort())
            for (const link of from(place)) {
                const one = ring.times(last.get(place), of(link));
                const had = next.get(link.to);
                next.set(link.to, had === undefined ? one : ring.plus(had, one));
            }
        last = new Map();
        for (const [place, more] of next) {
            const had = worth.get(place) ?? ring.zero;
            const now = ring.plus(had, more);
            if (same(had, now))
                continue;
            worth.set(place, now);
            last.set(place, more);
        }
    }
    const all = [...worth].sort(([a], [b]) => (a < b ? -1 : 1));
    const wanted = q.to && new Set(q.to);
    const value = new Map(wanted ? all.filter(([id]) => wanted.has(id)) : all);
    return settles ? standing(q, value, together(read)) : asHeld(value, together(read));
}
