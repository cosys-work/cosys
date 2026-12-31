/**
 * A concept read as a table: named columns, each a path into the record. Tiles never change, so the
 * rows taken out of one are kept beside it.
 *
 * @module
 */
import { bytesToHex, sha256Bytes } from '@cosys/crypto';
import { canonicalJson } from '@cosys/prismql';
import { closedRows } from '../kernel/log.js';
/** What a column of this type shows of a value. */
export function shown(v, type) {
    if (v === undefined || v === null)
        return null;
    if (type === 'int')
        return Number.isSafeInteger(v) ? v : null;
    if (type === 'real')
        return typeof v === 'number' ? v : null;
    if (type === 'bool')
        return typeof v === 'boolean' ? v : null;
    return typeof v === 'string' ? v : canonicalJson(v);
}
/** The part with only the rows that pass. */
export function only(part, test) {
    const { tile, rows, closed } = part;
    return {
        tile,
        rows: rows.filter(test),
        ...(closed && {
            closed: {
                sealed: closed.sealed.filter(test),
                redacted: closed.redacted.filter(test),
                moved: closed.moved.filter(test),
                invalid: closed.invalid.filter(test),
            },
        }),
    };
}
/** The part for a reader that asks only which records exist: those it cannot read are among them. */
export const existing = (part) => part.closed
    ? {
        tile: part.tile,
        rows: [...part.rows, ...closedRows(part.closed)].sort((a, b) => a - b),
    }
    : part;
const idsAt = (parts, rows) => parts.flatMap((p) => rows(p).map((at) => p.tile.ids[at])).sort();
/** The records whose content was redacted, or moved away from here. */
export const lostIn = (parts) => ({
    redacted: idsAt(parts, (p) => p.closed?.redacted ?? []),
    moved: idsAt(parts, (p) => p.closed?.moved ?? []),
});
/** Cuts named lately, by the tiles they cover. Tiles never change, so neither does the name of all their records. */
const CUTS = 32;
const cuts = new Map();
/** With more rows left out than this, a set of records is not remembered. */
const MOST_LEFT_OUT = 4096;
/** The tiles and the rows left out of each, which say exactly which records these are, or `null` for too many. */
function nameOf(parts) {
    const names = [];
    const left = parts.reduce((n, p) => n + p.tile.count - p.rows.length, 0);
    if (left > MOST_LEFT_OUT)
        return null;
    for (const { tile, rows } of parts) {
        if (rows.length === tile.count) {
            names.push(tile.id);
            continue;
        }
        const here = new Uint8Array(tile.count);
        for (const at of rows)
            here[at] = 1;
        const out = [];
        here.forEach((x, at) => x === 0 && out.push(at));
        names.push(`${tile.id}-${out.join('-')}`);
    }
    return names.sort().join();
}
/** Names the set of records an answer was read from: equal on every device that holds the same ones. */
export function cutOf(parts) {
    const name = nameOf(parts);
    const known = name === null ? undefined : cuts.get(name);
    if (known)
        return known;
    const ids = idsAt(parts, (p) => p.rows);
    const cut = {
        size: ids.length,
        digest: bytesToHex(sha256Bytes(new TextEncoder().encode(ids.join('\n')))),
    };
    if (name !== null) {
        cuts.set(name, cut);
        if (cuts.size > CUTS)
            cuts.delete(cuts.keys().next().value);
    }
    return cut;
}
