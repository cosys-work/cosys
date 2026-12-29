import { fromBase64 } from './deps.js';
import { verifyAssertion } from './assertions.js';
import { environment } from './environment.js';
/**
 * **An operator's invitation, and its vetting, as the public posts app reads them** (ADR-25 §3;
 * the SOMA handoff, WP-3). Two uses motivate it in this package: the operator's tool writes an
 * invitation (`packages/bridge-nostr`'s `makeInvitation`, which imports the prefix and the shape
 * from here) and SOMA reads one; the operator signs `vetted_by` (`vetInvitee`) and SOMA checks it.
 * Neither names a host or a health kind.
 *
 * @module
 */
/** How an invitation is written for the app to read. */
export const INVITATION_PREFIX = 'cosys-invite/1/';
/** An invitation read back, or null when the text is not one or has expired. */
export function readInvitation(text, now = environment().now()) {
    // A chat app may wrap it over lines, and a sender may write base64 for a URL.
    const trimmed = text.replace(/\s+/g, '');
    if (!trimmed.startsWith(INVITATION_PREFIX))
        return null;
    try {
        const value = JSON.parse(new TextDecoder().decode(fromBase64(trimmed.slice(INVITATION_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/'))));
        if (!/^[0-9a-f]{64}$/.test(value.operator ?? '') || !/^[0-9a-f]{32}$/.test(value.code ?? ''))
            return null;
        const until = Date.parse(value.until ?? '');
        if (!Number.isFinite(until) || until < now)
            return null;
        return { operator: value.operator, code: value.code, until: value.until };
    }
    catch {
        return null;
    }
}
/**
 * Whether `row` is a `vetted_by` about `unit`, signed by one of `operators` and within its window;
 * the vetting when it is, `null` otherwise. The receiver decides which operators it believes.
 */
export function vettingOf(row, unit, operators, now = environment().now()) {
    // The operators this reader believes are the directory keys a vetting counts from (PLAN M50-5).
    const verified = verifyAssertion(row, { receiver: unit, clinics: [], now, directory: operators });
    if ('refused' in verified)
        return null;
    const { assertion, signer } = verified.payload;
    if (assertion.claim !== 'vetted_by' || !operators.includes(signer))
        return null;
    if (!assertion.refs.some((ref) => ref.role === 'subject' && ref.kind === 'key' && ref.to === unit))
        return null;
    return { operator: signer, redistribution: (assertion.licences ?? []).includes('redistribution') };
}
