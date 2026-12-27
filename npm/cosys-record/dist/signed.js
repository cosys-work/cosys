/**
 * The bytes a signed row's signature covers (ADR-20 §4, generalised for ADR-23 §5; PLAN M20-4).
 *
 * Two kinds of row are signed by a key other than the author's install today: a clinic's `clinic:`
 * rows and an assertion. Both sign a context line and a canonical JSON array of the row header and
 * the body, so that a signed statement cannot be moved to another row and the bytes can be rebuilt
 * from the parsed payload rather than read off the wire. That shape is the substrate's; the
 * context line and the parts are each kind's.
 *
 * @module
 */
import { isAuthoredByAnother } from './kinds.js';
/**
 * The kinds whose payload their own author signs with these bytes, beside the ones another unit
 * writes and signs (`isAuthoredByAnother`: a clinic's `clinic:` rows, a bridge's, a payee's
 * `pay:open` and `pay:status`): an assertion (ADR-23 §5) and a payment request, which its payee
 * co-signs (ADR-28).
 */
export const SIGNED_BY_ITS_AUTHOR = ['assert', 'pay:request'];
/**
 * Whether a row's payload is covered by a signature over bytes rebuilt from it, so that any change
 * to the payload breaks the signature: the rows this module builds bytes for. Such a row is never
 * rewritten, in storage or in flight (ADR-37 §12 as amended 2026-11-28, rule L1, call S8).
 */
export function payloadIsSigned(kind) {
    return isAuthoredByAnother(kind) || SIGNED_BY_ITS_AUTHOR.includes(kind);
}
/**
 * A value as canonical JSON: object keys sorted, `undefined` members dropped, nothing else
 * changed. A row is parsed and re-written on its way to a phone, so sorted keys are what make the
 * rebuild exact whatever order a writer used.
 */
export function canonicalJson(value) {
    if (value === null || typeof value !== 'object')
        return JSON.stringify(value);
    if (Array.isArray(value))
        return `[${value.map(canonicalJson).join(',')}]`;
    const entries = Object.entries(value)
        .filter(([, child]) => child !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`).join(',')}}`;
}
/** `context`, a newline, and the canonical JSON of the header's four fields followed by `parts`. */
export function signedRowMessage(context, header, parts) {
    return new TextEncoder().encode(`${context}\n${canonicalJson([header.id, header.kind, header.deviceId, header.occurredAt, ...parts])}`);
}
