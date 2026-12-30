/**
 * Reading what tables read badly: JSON and versions. Arrays, vectors and time series are beside this.
 * Each keeps the line SQL keeps.
 *
 * @module
 */
import { cluesOf } from '../kernel/filter.js';
import { lostOf, settled } from './answer.js';
import { proposed } from './lookup.js';
import { leaves, matches } from './json.js';
import { cutOf, existing } from './table.js';
// JSON.
/** The records of a concept whose body holds the pattern. */
export async function containing(log, concept, pattern) {
    const plain = leaves(pattern, '', []).filter(([path]) => path !== '');
    const ranges = Object.fromEntries(plain.flatMap(([path, v]) => (typeof v === 'number' ? [[path, [v, v]]] : [])));
    const clues = cluesOf(pattern);
    const parts = await log.parts([concept], ranges, clues);
    const test = matches(pattern);
    const out = [];
    for (const part of parts)
        for (const at of proposed(part, clues, null))
            if (test(part.tile, at))
                out.push(part.tile.record(at));
    return settled(out, parts);
}
const readable = async (log, q) => {
    const found = await log.scan({ concepts: [q.concept], entities: [q.entity] });
    return found
        .filter((r) => q.asOf === undefined || r.stamp <= q.asOf)
        .sort((a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : 1));
};
/** Every version of an entity, oldest first. A redacted one is no longer known to be the entity's. */
export const versions = async (log, q) => ({
    standing: 'settled',
    value: await readable(log, q),
    ...(await lostOf(log, q.concept)),
});
/**
 * The versions nothing held here supersedes. More than one means two were written apart, and nobody
 * has chosen. A record that supersedes one of them may still arrive. What a redacted record superseded
 * stays superseded: a redaction does not bring an old version back.
 */
export async function heads(log, q) {
    const all = await readable(log, q);
    const later = (await log.scan({ targets: all.map((r) => r.id) })).filter((r) => q.asOf === undefined || r.stamp <= q.asOf);
    const old = new Set(later.flatMap((r) => r.refs.filter((x) => x.role === 'supersedes').map((x) => x.target)));
    const ids = new Set([...all, ...later].map((r) => r.id));
    return {
        standing: 'as-held',
        value: all.filter((r) => !old.has(r.id)),
        cut: cutOf((await log.partsOf([...ids])).map(existing)),
        ...(await lostOf(log, q.concept)),
    };
}
