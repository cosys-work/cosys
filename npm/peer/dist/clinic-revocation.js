import { ed25519, fromBase64, hexToBytes, toBase64, utf8 } from './deps.js';
import { environment } from './environment.js';
const CLINIC_REVOKED_CONTEXT = 'tapp-clinic-directory/revoked/v1';
const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;
/** The bytes the directory key signs: a context line, then every field as one JSON array. */
export function clinicRevokedBytes(statement) {
    return utf8(`${CLINIC_REVOKED_CONTEXT}\n${JSON.stringify([
        statement.version,
        statement.claim,
        statement.clinicKey,
        statement.revokedAt,
    ])}`);
}
/**
 * A signed revocation read from anything (a stored row, a peer's offer, the service's answer), or
 * null when it is not one. Its shape only: `clinicRevokedProblem` decides whether it is believed.
 */
export function signedClinicRevokedOf(value) {
    if (typeof value !== 'object' || value === null)
        return null;
    const { statement, signer, signature } = value;
    if (typeof statement !== 'object' || statement === null)
        return null;
    const { version, claim, clinicKey, revokedAt } = statement;
    if (version !== 1 || claim !== 'revoked')
        return null;
    if (typeof clinicKey !== 'string' || typeof revokedAt !== 'string')
        return null;
    if (typeof signer !== 'string' || typeof signature !== 'string')
        return null;
    return { statement: { version, claim, clinicKey, revokedAt }, signer, signature };
}
/** Checks a revocation against the directory keys the app pins, offline. */
export function clinicRevokedProblem(signed, trustedSigners) {
    const { statement } = signed;
    if (statement.version !== 1 ||
        statement.claim !== 'revoked' ||
        !HEX64.test(statement.clinicKey) ||
        Number.isNaN(Date.parse(statement.revokedAt))) {
        return 'shape';
    }
    if (!HEX64.test(signed.signer) || !trustedSigners.includes(signed.signer))
        return 'signer';
    if (!HEX128.test(signed.signature))
        return 'signature';
    try {
        if (!ed25519.verify(hexToBytes(signed.signature), clinicRevokedBytes(statement), hexToBytes(signed.signer))) {
            return 'signature';
        }
    }
    catch {
        return 'signature';
    }
    return null;
}
/**
 * The clinic keys whose listing has ended by `now`, each with the earliest moment one believed
 * revocation ended it. A revocation dated after `now` is held and not yet in force.
 */
export function endedClinics(statements, trustedSigners, now = environment().now()) {
    const ended = new Map();
    for (const signed of statements) {
        if (clinicRevokedProblem(signed, trustedSigners) !== null)
            continue;
        const { clinicKey, revokedAt } = signed.statement;
        if (Date.parse(revokedAt) > now)
            continue;
        const before = ended.get(clinicKey);
        if (before === undefined || Date.parse(revokedAt) < Date.parse(before)) {
            ended.set(clinicKey, revokedAt);
        }
    }
    return ended;
}
/**
 * The link form of a revocation, for the operator to hand to a closed clinic's patients: this
 * prefix and unpadded base64url JSON of the signer, the signature and the statement's fields in a
 * fixed order. `clinic-directory-cli.mjs link` prints the same.
 */
export const CLINIC_REVOKED_PREFIX = 'tapp://clinic-revoked/1/';
export function encodeClinicRevokedLink(signed) {
    const json = JSON.stringify([
        signed.signer,
        signed.signature,
        signed.statement.version,
        signed.statement.claim,
        signed.statement.clinicKey,
        signed.statement.revokedAt,
    ]);
    return (CLINIC_REVOKED_PREFIX +
        toBase64(utf8(json)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
}
/**
 * The revocation in a scanned, typed or tapped text, or null for anything else. Whitespace is
 * ignored and the prefix is matched without regard to case, as a clinic's code is. Not yet
 * believed: `clinicRevokedProblem` decides that.
 */
export function decodeClinicRevokedLink(input) {
    const trimmed = input.replace(/\s+/g, '');
    if (trimmed.slice(0, CLINIC_REVOKED_PREFIX.length).toLowerCase() !== CLINIC_REVOKED_PREFIX) {
        return null;
    }
    try {
        const padded = trimmed
            .slice(CLINIC_REVOKED_PREFIX.length)
            .replace(/-/g, '+')
            .replace(/_/g, '/');
        const bytes = fromBase64(padded + '='.repeat((4 - (padded.length % 4)) % 4));
        const fields = JSON.parse(new TextDecoder().decode(bytes));
        if (!Array.isArray(fields) || fields.length !== 6)
            return null;
        const [signer, signature, version, claim, clinicKey, revokedAt] = fields;
        return signedClinicRevokedOf({
            signer,
            signature,
            statement: { version, claim, clinicKey, revokedAt },
        });
    }
    catch {
        return null;
    }
}
