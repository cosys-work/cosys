/**
 * What a reader outside SQL gives back, and the filters its readers share. What only grows is
 * `settled`. What a later record could take back is `as-held`, and names the records it was read from.
 *
 * @module
 */
import { cluesOf } from '../kernel/filter.js';
import { proposed } from './lookup.js';
import { matches } from './json.js';
import { cutOf, lostIn, only } from './table.js';
export const settled = (value, parts) => ({
    standing: 'settled',
    value,
    ...lostIn(parts),
});
export const lostOf = async (log, concept) => (await log.lostOf?.(concept)) ?? { redacted: [], moved: [] };
export const asHeld = (value, parts) => ({
    standing: 'as-held',
    value,
    cut: cutOf(parts),
    ...lostIn(parts),
});
export function* rowsIn(parts) {
    for (const { tile, rows } of parts)
        for (const at of rows)
            yield [tile, at];
}
/** A concept's tiles, with only the rows that pass. */
export async function among(log, concept, f) {
    const { from = null, to = null } = f;
    const entities = f.entity === undefined ? null : new Set(typeof f.entity === 'string' ? [f.entity] : f.entity);
    const clues = f.where === undefined ? [] : cluesOf(f.where);
    const parts = (entities && (await log.partsAbout?.(concept, [...entities]))) ??
        (await log.parts([concept], from === null && to === null ? {} : { '@stamp': [from, to] }, clues));
    const test = f.where === undefined ? null : matches(f.where);
    if (from === null && to === null && !entities && !test)
        return parts;
    return parts.map((part) => {
        const { tile } = part;
        const inTime = (at) => {
            const t = tile.stamps[at];
            return (from === null || t >= from) && (to === null || t <= to);
        };
        // Whose record a redacted one was is not known any more, so all of them are named.
        return {
            ...only({ ...part, rows: [] }, inTime),
            rows: proposed(part, clues, entities).filter((at) => inTime(at) &&
                (!entities || entities.has(tile.entities[at])) &&
                (!test || test(tile, at))),
        };
    });
}
