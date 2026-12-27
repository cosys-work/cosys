import { BRIDGE_KINDS, bytesToHex, ed25519, fromBase64, hexToBytes, isBridgeKind, isProtocol, PROTOCOLS, sha256, toBase64, utf8, } from './deps.js';
import { environment } from './environment.js';
/** A relay address a bridge entry may name: `wss://`, a lowercase host, an optional port and path. */
export const RELAY_URL = /^wss:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[0-9]{1,5})?(\/[A-Za-z0-9._~\/-]*)?$/;
/** The most relays one entry names. */
export const RELAYS_MAX = 8;
/** The longest a bridge entry may be valid, from `issuedAt` to `expiresAt`, in days. */
export const BRIDGE_ENTRY_MAX_DAYS = 400;
const BRIDGE_ENTRY_CONTEXT = 'tapp-bridge-directory/v1';
const HEX64 = /^[0-9a-f]{64}$/;
/**
 * The bytes the operator signs: every field in a fixed order, as one JSON array after a context
 * line. `packages/peer/server/bridge-directory.mjs` builds the same bytes in Node; the vectors in
 * `bridge-directory-vectors.json` hold both to it.
 */
export function bridgeEntryBytes(entry) {
    return utf8(`${BRIDGE_ENTRY_CONTEXT}\n${JSON.stringify([
        entry.version,
        entry.bridgeKey,
        entry.name,
        entry.operator,
        entry.clinicKey,
        entry.protocols,
        entry.kinds,
        entry.tier.name,
        entry.backupWindowDays,
        entry.issuedAt,
        entry.expiresAt,
        // Only when there are any (2026-10-24), so an entry without them is the bytes it was.
        ...(entry.relays === undefined ? [] : [entry.relays]),
    ])}`);
}
/**
 * Why `bridgeEntryProblem` refused an entry: a malformed entry, a signer the app does not trust, a
 * signature that does not verify, an entry not yet issued or already expired (with a day's grace
 * either side), or a validity longer than `BRIDGE_ENTRY_MAX_DAYS`.
 */
/**
 * The kinds a bridge's entry may list: a bridge's own, and `pay:status` for a request-to-pay
 * bridge, which a phone takes only from a bridge whose operator-signed entry lists it (ADR-28
 * call 18, 2026-11-05).
 */
export const ENTRY_KINDS = [...BRIDGE_KINDS, 'pay:status'];
const isEntryKind = (kind) => isBridgeKind(kind) || kind === 'pay:status';
const text = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max;
function entryShapeOk(entry) {
    const list = (value, ok, all) => Array.isArray(value) &&
        value.length > 0 &&
        value.length <= all.length &&
        new Set(value).size === value.length &&
        value.every((item) => typeof item === 'string' && ok(item));
    return (entry.version === 1 &&
        HEX64.test(entry.bridgeKey) &&
        text(entry.name, 120) &&
        text(entry.operator, 120) &&
        (entry.clinicKey === null || HEX64.test(entry.clinicKey)) &&
        list(entry.protocols, isProtocol, PROTOCOLS) &&
        list(entry.kinds, isEntryKind, ENTRY_KINDS) &&
        text(entry.tier?.name, 40) &&
        Number.isInteger(entry.backupWindowDays) &&
        entry.backupWindowDays >= 0 &&
        entry.backupWindowDays <= 365 &&
        !Number.isNaN(Date.parse(entry.issuedAt)) &&
        !Number.isNaN(Date.parse(entry.expiresAt)) &&
        (entry.relays === undefined ||
            (Array.isArray(entry.relays) &&
                entry.relays.length > 0 &&
                entry.relays.length <= RELAYS_MAX &&
                new Set(entry.relays).size === entry.relays.length &&
                entry.relays.every((url) => typeof url === 'string' && RELAY_URL.test(url)))));
}
/** Checks a signed entry against the directory keys the app trusts and the clock, offline. */
export function bridgeEntryProblem(signed, trustedSigners, now = environment().now()) {
    const { entry } = signed;
    if (typeof entry !== 'object' || entry === null || !entryShapeOk(entry))
        return 'shape';
    if (!HEX64.test(signed.signer) || !trustedSigners.includes(signed.signer))
        return 'signer';
    if (!/^[0-9a-f]{128}$/.test(signed.signature))
        return 'signature';
    if (!ed25519.verify(hexToBytes(signed.signature), bridgeEntryBytes(entry), hexToBytes(signed.signer))) {
        return 'signature';
    }
    const issued = Date.parse(entry.issuedAt);
    const expires = Date.parse(entry.expiresAt);
    if (expires <= issued || expires - issued > BRIDGE_ENTRY_MAX_DAYS * 86_400_000)
        return 'too_long';
    // A day's grace either side, for a phone whose clock is a little wrong, as for a clinic's entry.
    if (issued > now + 86_400_000)
        return 'not_yet';
    if (expires < now - 86_400_000)
        return 'expired';
    return null;
}
/**
 * What `verifyBridgeRow` takes: each bridge the patient paired with, by key, and the kinds its
 * entry permits. An entry that no longer verifies (expired, a signer the app stopped trusting)
 * drops out, so its bridge's next row is refused as unpaired.
 */
export function pairedBridges(entries, trustedSigners, now = environment().now()) {
    const paired = new Map();
    for (const signed of entries) {
        if (bridgeEntryProblem(signed, trustedSigners, now) !== null)
            continue;
        paired.set(signed.entry.bridgeKey, new Set(signed.entry.kinds));
    }
    return paired;
}
/**
 * The entry read as an assertion (ADR-23 §5): the operator's directory key says `bridge_of` about
 * the bridge key, between the entry's dates, naming the clinic that runs it when one does. A
 * reading of the entry the phone holds, not a second copy; `bridgeEntryProblem` decides whether it
 * is believed.
 */
export function bridgeOfAssertion(signed) {
    const { entry } = signed;
    return {
        signer: signed.signer,
        assertion: {
            claim: 'bridge_of',
            refs: [
                { role: 'subject', to: entry.bridgeKey, kind: 'key' },
                ...(entry.clinicKey === null
                    ? []
                    : [{ role: 'operator', to: entry.clinicKey, kind: 'key' }]),
            ],
            validFrom: entry.issuedAt,
            validUntil: entry.expiresAt,
        },
    };
}
// ── The patient's half of pairing (ADR-22 §6; PLAN M19-3) ──────────────────────────────────────
const PAIRING_CONTEXT = 'tapp-bridge/pairing-code/v1';
/** A one-time pairing code is 32 hex characters: sixteen random bytes, too many to guess. */
export const PAIRING_CODE = /^[0-9a-f]{32}$/;
/**
 * What a one-time pairing code is kept as, by the bridge and in the patient's assertion: a digest
 * bound to the bridge key, so a code offered to one bridge pairs nothing at another, and the code
 * itself never leaves the patient's phone or the foreign side that printed it.
 */
export function pairingCodeDigest(bridgeKey, code) {
    return bytesToHex(sha256(utf8(`${PAIRING_CONTEXT}\n${bridgeKey}\n${code}`)));
}
/**
 * The assertion a patient's phone signs to pair with a bridge as one foreign subject: `paired_with`
 * about the bridge key, the subject as an `origin` (`fhir:Patient/…`, `csv:<lab>/<number>`), and
 * the code's digest as its evidence. The bridge believes it only when that digest was offered for
 * that subject (`@cosys/bridge`'s `pairing.ts`). A lab number alone is printed on paper and
 * guessable, so it is never enough.
 */
export function bridgePairingAssertion(options) {
    if (!PAIRING_CODE.test(options.code))
        throw new Error('a pairing code is 32 hex characters');
    return {
        claim: 'paired_with',
        refs: [
            { role: 'subject', to: options.bridgeKey, kind: 'key' },
            { role: 'origin', to: options.subject, kind: 'origin' },
        ],
        validFrom: options.validFrom,
        evidence: [
            { role: 'subject', to: pairingCodeDigest(options.bridgeKey, options.code), kind: 'blob' },
        ],
    };
}
/**
 * What a lab prints on a report for the patient to scan (PLAN M19-3): the operator-signed entry
 * of the bridge that will carry the results, the patient's subject at that lab, and the one-time
 * code. The phone checks the entry against the directory keys it ships (`bridgeEntryProblem`)
 * before it shows the bridge, as it does a clinic's invite; the code goes to the provisioning
 * service once, to open the intake, and to nobody else.
 */
export const BRIDGE_INVITE_PREFIX = 'tapp://bridge/1/';
/**
 * Encodes an invite as `BRIDGE_INVITE_PREFIX` followed by unpadded base64url JSON. Throws when the
 * code is not a valid pairing code.
 */
export function encodeBridgeInvite(invite) {
    if (!PAIRING_CODE.test(invite.code))
        throw new Error('a pairing code is 32 hex characters');
    const json = JSON.stringify({ s: invite.signed, u: invite.subject, c: invite.code });
    return (BRIDGE_INVITE_PREFIX +
        toBase64(utf8(json)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
}
/** The invite in a scanned text, or null for anything else. Its entry is not yet believed. */
export function decodeBridgeInvite(input) {
    const trimmed = input.replace(/\s+/g, '');
    if (trimmed.slice(0, BRIDGE_INVITE_PREFIX.length).toLowerCase() !== BRIDGE_INVITE_PREFIX)
        return null;
    try {
        const padded = trimmed.slice(BRIDGE_INVITE_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/');
        const bytes = fromBase64(padded + '='.repeat((4 - (padded.length % 4)) % 4));
        const parsed = JSON.parse(new TextDecoder().decode(bytes));
        if (typeof parsed.u !== 'string' ||
            typeof parsed.c !== 'string' ||
            !PAIRING_CODE.test(parsed.c))
            return null;
        const signed = parsed.s;
        if (typeof signed !== 'object' ||
            signed === null ||
            typeof signed.signer !== 'string' ||
            typeof signed.signature !== 'string' ||
            typeof signed.entry !== 'object' ||
            signed.entry === null)
            return null;
        return { signed, subject: parsed.u, code: parsed.c };
    }
    catch {
        return null;
    }
}
