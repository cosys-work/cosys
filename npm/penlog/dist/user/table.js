/**
 * A concept read as a table: named columns, each a path into the record. Tiles never change, so the
 * rows taken out of one are kept beside it.
 *
 * @module
 */
import { bytesToHex, sha256Bytes } from '@cosys/crypto';
import { canonicalJson } from '@cosys/prismql';
import { closedRows } from '../kernel/log.js';
function cellOf(tile, at, { path, type }) {
    let v;
    if (path.startsWith('@ref.')) {
        const found = tile.refs(at).filter((x) => x.role === path.slice(5));
        v = found.length === 1 ? found[0]?.target : null;
    }
    else
        v = tile.value(path, at);
    return shown(v, type);
}
/** What a column of this type shows of a value. */
export function shown(v, type) {
    if (v === undefined || v === null)
        return null;
    if (type === 'int')
        return Number.isSafeInteger(v) ? v : null;
    if (type === 'bool')
        return typeof v === 'boolean' ? v : null;
    return typeof v === 'string' ? v : canonicalJson(v);
}
const kept = new WeakMap();
export function rowsOf({ tile, rows }, columns) {
    let byColumns = kept.get(tile);
    if (!byColumns)
        kept.set(tile, (byColumns = new Map()));
    const key = JSON.stringify(columns.map((c) => [c.path, c.type]));
    let all = byColumns.get(key);
    if (!all) {
        all = Array.from({ length: tile.count }, (_, at) => columns.map((c) => cellOf(tile, at, c)));
        byColumns.set(key, all);
    }
    const found = all;
    return rows.length === tile.count ? found : rows.map((at) => found[at]);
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
/** Names the set of records an answer was read from: equal on every device that holds the same ones. */
export function cutOf(parts) {
    const whole = parts.every((p) => p.rows.length === p.tile.count);
    const name = whole
        ? parts
            .map((p) => p.tile.id)
            .sort()
            .join()
        : '';
    const known = whole ? cuts.get(name) : undefined;
    if (known)
        return known;
    const ids = idsAt(parts, (p) => p.rows);
    const cut = {
        size: ids.length,
        digest: bytesToHex(sha256Bytes(new TextEncoder().encode(ids.join('\n')))),
    };
    if (whole) {
        cuts.set(name, cut);
        if (cuts.size > CUTS)
            cuts.delete(cuts.keys().next().value);
    }
    return cut;
}
