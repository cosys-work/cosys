/**
 * The latest version of each entity, and a flat file of them for a report.
 *
 * A record is out of date once another that is held says it `supersedes` it. What has come and what has
 * been superseded or ended both only grow, so the frontier, which is one less the other, comes out the same in
 * whatever order records arrive. It is not settled itself: a record that comes later may
 * supersede one in it. Ask a snapshot of the log, or in SQL under a close, for one that stays as it is.
 *
 * @module
 */
import { bytesToHex, sha256Bytes } from '@cosys/crypto';
import { canonicalJson } from '@cosys/prismql';
import { asHeld } from './answer.js';
import { endedIn } from './ended.js';
import { parquetOf } from './parquet.js';
import { existing, only } from './table.js';
const SUPERSEDES = 'supersedes';
/** What a record of another concept says when it may take one out of the frontier. */
const TAKES_OUT = [SUPERSEDES, 'asks'];
/** Of `parts`, the rows in the frontier. `all` is every record that may supersede or end one of them. */
export function frontierIn(parts, all, which) {
    const before = new Map();
    const superseded = new Set();
    for (const { tile, rows } of all.map(existing))
        for (const at of rows) {
            const old = tile
                .refs(at)
                .filter((x) => x.role === SUPERSEDES)
                .map((x) => x.target);
            before.set(tile.ids[at], old);
            for (const id of old)
                superseded.add(id);
        }
    for (const id of endedIn(all))
        superseded.add(id);
    const left = parts.map((p) => only(p, (at) => !superseded.has(p.tile.ids[at])));
    /** Held versions on the longest line back from a record, itself included. */
    const depths = new Map();
    const depthOf = (id) => {
        const path = [id];
        while (path.length > 0) {
            const at = path[path.length - 1];
            const old = (before.get(at) ?? []).filter((x) => before.has(x));
            if (!depths.has(at)) {
                // Marks where it has been, so that ids which go round in a circle end here too.
                depths.set(at, 1);
                path.push(...old.filter((x) => !depths.has(x)));
            }
            else {
                depths.set(at, 1 + Math.max(0, ...old.map((x) => depths.get(x))));
                path.pop();
            }
        }
        return depths.get(id);
    };
    const best = new Map();
    const tips = new Map();
    // A record stands in one tile or in more, and counts once.
    const seen = new Set();
    for (const { tile, rows } of left)
        for (const at of rows) {
            const [id, entity] = [tile.ids[at], tile.entities[at]];
            if (seen.has(id))
                continue;
            seen.add(id);
            tips.set(entity, (tips.get(entity) ?? 0) + 1);
            if (which === 'tips')
                continue;
            const tip = { id, depth: depthOf(id), stamp: tile.stamps[at] };
            const now = best.get(entity);
            if (!now ||
                (tip.depth - now.depth || tip.stamp - now.stamp || (tip.id > now.id ? 1 : -1)) > 0)
                best.set(entity, tip);
        }
    if (which === 'tips')
        return { parts: left, tips };
    const kept = new Set([...best.values()].map((x) => x.id));
    // What cannot be read is not in the answer, and is still named by it.
    return {
        parts: left.map((p) => ({
            ...p,
            rows: p.rows.filter((at) => kept.has(p.tile.ids[at])),
        })),
        tips,
    };
}
/** The records stamped by then, of a concept or of all. */
export async function byThen(log, concepts, asOf) {
    const parts = await log.parts(concepts, asOf === undefined ? {} : { '@stamp': [null, asOf] });
    return asOf === undefined
        ? parts
        : parts.map((p) => only(p, (at) => p.tile.stamps[at] <= asOf));
}
/** Every value in a body by its path, with `.` between keys. A list, or an object with nothing in it, is JSON. */
function flatten(value, path, out) {
    if (value === null || value === undefined)
        return;
    if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0)
        for (const [key, x] of Object.entries(value))
            flatten(x, path === '' ? key : `${path}.${key}`, out);
    else if (typeof value === 'object')
        out.set(path, canonicalJson(value));
    else
        out.set(path, value);
}
const typeOf = (cells) => {
    const all = (test) => cells.every((x) => x === null || test(x));
    if (cells.every((x) => x === null))
        return 'text';
    if (all((x) => typeof x === 'boolean'))
        return 'bool';
    if (all((x) => Number.isSafeInteger(x)))
        return 'int';
    return all((x) => typeof x === 'number') ? 'real' : 'text';
};
/**
 * The latest version of every entity of a concept as one flat table. Each row begins with whose version it is,
 * its id, who wrote it, its stamp as `_updated`, and in `_tips` how many versions stand beside each other for
 * that entity: more than 1 means that somebody has to choose. Then comes a column for each value found in
 * the bodies, such as `address.city`.
 */
export async function flatFrontier(log, q) {
    // A later version may be of a later concept, so the whole log is asked for what supersedes.
    const all = await byThen(log, undefined, q.asOf);
    const own = all.filter((p) => p.tile.concept === q.concept);
    const { parts, tips } = frontierIn(own, all, q.frontier ?? 'head');
    const found = new Map();
    for (const { tile, rows } of parts)
        for (const at of rows) {
            const [id, entity] = [tile.ids[at], tile.entities[at]];
            if (found.has(id))
                continue;
            const body = new Map();
            flatten(tile.body(at), '', body);
            const author = tile.authors[at];
            const stamp = tile.stamps[at];
            found.set(id, { entity, head: [entity, id, author, stamp, tips.get(entity) ?? 1], body });
        }
    const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    const rows = [...found.entries()]
        .sort(([a, x], [b, y]) => order(x.entity, y.entity) || order(a, b))
        .map(([, x]) => x);
    const names = [...new Set(rows.flatMap((x) => [...x.body.keys()]))].sort(order);
    const mine = ['_entity', '_id', '_author', '_updated', '_tips'];
    // A body may use such a name itself. The record's own comes first and the body's keeps its place with a mark.
    const called = (name) => mine.includes(name) || name === '' ? `body.${name}` : name;
    const columns = [
        ...mine.map((n) => [n, n === '_updated' || n === '_tips' ? 'int' : 'text']),
        ...names.map((n) => [called(n), typeOf(rows.map((x) => x.body.get(n) ?? null))]),
    ];
    const cells = rows.map((x) => [...x.head, ...names.map((n) => x.body.get(n) ?? null)].map((c, i) => columns[i]?.[1] === 'text' && c !== null && typeof c !== 'string' ? canonicalJson(c) : c));
    return asHeld({ columns, rows: cells }, readFor([q.concept], all));
}
/** What a frontier of these concepts is read from: their records, and those of others that supersede or ask for one to be ended. */
export const readFor = (concepts, all) => all.flatMap((p) => {
    if (concepts.includes(p.tile.concept))
        return [p];
    const part = only(existing(p), (at) => p.tile.refs(at).some((x) => TAKES_OUT.includes(x.role)));
    return part.rows.length > 0 ? [part] : [];
});
/**
 * CSV by RFC 4180, with the names first. A text that a spreadsheet would run as a formula gets a `'` in front,
 * since anyone who can write a record could write one.
 */
export function csvOf({ columns, rows }) {
    const cell = (x) => {
        if (x === null)
            return '';
        if (typeof x !== 'string')
            return String(x);
        const safe = /^[=+\-@\t\r]/.test(x) ? `'${x}` : x;
        return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
    };
    return [columns.map(([n]) => n), ...rows].map((r) => `${r.map(cell).join(',')}\r\n`).join('');
}
/**
 * The same as a file to keep or send. Its name says the concept, the time asked about, and which records it was
 * read from, so one made again from the same records has the same name and the same bytes.
 */
export async function exported(log, q, as) {
    const { value, ...rest } = await flatFrontier(log, q);
    const bytes = as === 'csv' ? new TextEncoder().encode(csvOf(value)) : parquetOf(value.columns, value.rows);
    const read = bytesToHex(sha256Bytes(new TextEncoder().encode(canonicalJson([rest.cut.digest, rest.redacted, rest.moved])))).slice(0, 8);
    const name = [
        q.concept.replaceAll(/[^\w.@-]/g, '_'),
        q.frontier ?? 'head',
        ...(q.asOf === undefined ? [] : [String(q.asOf)]),
        read,
    ].join('-');
    return { ...rest, value: { name: `${name}.${as}`, bytes } };
}
