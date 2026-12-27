import { blankRowFields, relayOf } from './deps.js';
import { bridgeEntryProblem, pairedBridges } from './bridge-directory.js';
import { verifyBridgeRow } from './bridge-rows.js';
import { readImport } from './forwarded.js';
/**
 * A row of `kind` at the import's date, asked of the inner view to learn whether the grant carries
 * that kind then. Only its kind and dates are read by a grant's scope; the payload is empty.
 */
function probe(row, kind) {
    return { ...row, kind: kind, payload: '{}', source: 'manual', ...blankRowFields() };
}
/**
 * The clinic's grant view with the forwarding route around it (the module note). `inner` is the
 * view the clinic's grant produced; null when the grant has ended, in which case nothing is
 * forwarded either.
 */
export function labForwardRoute(inner, options) {
    const paired = pairedBridges(options.entries, options.trusted, options.now);
    const entryOf = new Map(options.entries.map((signed) => [signed.entry.bridgeKey, signed]));
    const forwarded = new Map();
    const forward = (row) => {
        if (relayOf(row.kind) !== 'paired_clinic')
            return null;
        const read = readImport(row);
        if (read === null || !options.shapes.includes(read.as))
            return null;
        if (!('payload' in verifyBridgeRow(row, paired, options.patient)))
            return null;
        const signed = entryOf.get(read.bridge);
        if (signed === undefined)
            return null;
        // The grant carries lab results at this row's date, or nothing goes.
        if (inner.project(probe(row, options.carries)) === null)
            return null;
        return signed;
    };
    return {
        name: inner.name,
        attachments: inner.attachments,
        project(row) {
            if (relayOf(row.kind) === undefined)
                return inner.project(row);
            const signed = forward(row);
            if (signed === null)
                return null;
            forwarded.set(row.id, signed);
            return row;
        },
        rowAttachments(row) {
            // A bridged row carries no files of the patient's; the lab's foreign object is in its payload.
            if (forwarded.has(row.id))
                return false;
            return inner.rowAttachments?.(row);
        },
        companion(row) {
            return forwarded.get(row.id) ?? inner.companion?.(row);
        },
    };
}
/**
 * Whether a forwarded `bridge:import` may land at the clinic: the entries are what the batch
 * carried beside it, unparsed; `patient` is the paired patient's key; `trusted` the directory keys
 * the clinic ships. The entry must verify now and name the row's bridge, and the row must verify
 * against it, be for this patient, be of a kind the entry permits and of a forwarded shape.
 */
export function checkForwardedImport(row, entries, options) {
    const read = readImport(row);
    if (read === null || relayOf(row.kind) !== 'paired_clinic')
        return { ok: false, refused: 'shape' };
    if (!options.shapes.includes(read.as))
        return { ok: false, refused: 'shape' };
    const candidates = entries.filter((item) => typeof item === 'object' &&
        item !== null &&
        typeof item.entry === 'object' &&
        item.entry !== null &&
        item.entry.bridgeKey === read.bridge);
    if (candidates.length === 0)
        return { ok: false, refused: 'no_entry' };
    const signed = candidates.find((item) => bridgeEntryProblem(item, options.trusted, options.now) === null);
    if (signed === undefined)
        return { ok: false, refused: 'entry' };
    const verified = verifyBridgeRow(row, new Map([[read.bridge, new Set(signed.entry.kinds)]]), options.patient);
    if ('refused' in verified)
        return { ok: false, refused: verified.refused };
    return { ok: true, entry: signed };
}
