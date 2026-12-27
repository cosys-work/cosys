/**
 * The translation (ADR-22 §1): one foreign object to zero or more `bridge:` rows, each naming its
 * origin. A codec is pure. It does not sign, send, remember or look anything up; it says which
 * foreign subject the rows are for and the loop finds the patient, so a codec cannot address a
 * row to someone the bridge was never paired with.
 *
 * **Three outcomes**, the loop's deferral rule:
 * - `write`: rows for one foreign subject, signed and deposited by the outbox (an effect);
 * - `defer`: not yet, because something it needs has not arrived (a report's observations, a
 *   pairing for its subject); the item is kept and retried on the next run;
 * - `refuse`: never, with a reason the inbox may pass back to the foreign side.
 * @module
 */
import { bytesToHex, sha256Bytes } from '@cosys/crypto';
import { FOREIGN_TEXT_MAX, } from '@cosys/record/bridge';
/** The foreign object as an import keeps it: verbatim when small, by its digest when not. */
export function keepForeign(raw) {
    if (raw.text.length > 0 && raw.text.length <= FOREIGN_TEXT_MAX)
        return { mediaType: raw.mediaType, text: raw.text };
    const bytes = new TextEncoder().encode(raw.text);
    return { mediaType: raw.mediaType, sha256: bytesToHex(sha256Bytes(bytes)), bytes: bytes.length };
}
/** The origin a draft names, or `null` (a receipt answers a request and names none). */
export function originOfDraft(draft) {
    const refs = draft.body
        .refs ?? [];
    return refs.find((ref) => ref.role === 'origin')?.to ?? null;
}
