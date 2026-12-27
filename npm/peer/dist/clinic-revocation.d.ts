/**
 * A clinic's listing, ended (ADR-20 open question 1, C3; PLAN "Owed from the founder calls of
 * 2026-10-23 and 2026-10-24").
 *
 * **A clinic that closes is removed by a signed `revoked`** (founder, 2026-10-24). The directory
 * key's statement that one clinic key is no longer listed, from `revokedAt`. The operator signs it
 * offline with `packages/peer/server/clinic-directory-cli.mjs revoke`, which builds the same bytes
 * in Node; the vectors in `clinic-directory-vectors.json` hold both sides to them.
 *
 * It reaches a phone the ways a directory statement does: as a link or a code the patient opens
 * (`CLINIC_REVOKED_PREFIX`), from a peer in a direct session beside the plugin catalogue's
 * statements, and from the provisioning service, which serves what it holds and is trusted only to
 * hold it (`createDirectoryClient`'s `revoked`). Each is checked here against the directory keys
 * the app pins, offline, so whoever carried it, nothing it says is believed unless the operator's
 * directory key signed it.
 *
 * **What it changes on a phone** is the app's: from `revokedAt`, rows from that clinic key stop
 * landing, and everything it already sent stays where it is (C3; the log is append-only).
 *
 * Its own module rather than `clinic.ts`, whose exports `check-peer-fence.mjs` §6 keeps to the
 * one route that pairs a clinic: ending a clinic's listing pairs nobody and grants nothing.
 */
/** The statement the directory key signs. */
export interface ClinicRevokedStatement {
    /** The statement format; only `1` exists. */
    readonly version: 1;
    /** The claim, ADR-23 §5's `revoked`. */
    readonly claim: 'revoked';
    /** The clinic key whose listing ended, lowercase hex. */
    readonly clinicKey: string;
    /** ISO 8601. From this moment the clinic is not listed. */
    readonly revokedAt: string;
}
/** A revocation with the directory key's signature over it. */
export interface SignedClinicRevoked {
    readonly statement: ClinicRevokedStatement;
    /** The directory key, lowercase hex. Must be one the app pins. */
    readonly signer: string;
    /** Ed25519 over `clinicRevokedBytes(statement)`, lowercase hex. */
    readonly signature: string;
}
/** The bytes the directory key signs: a context line, then every field as one JSON array. */
export declare function clinicRevokedBytes(statement: ClinicRevokedStatement): Uint8Array;
/**
 * A signed revocation read from anything (a stored row, a peer's offer, the service's answer), or
 * null when it is not one. Its shape only: `clinicRevokedProblem` decides whether it is believed.
 */
export declare function signedClinicRevokedOf(value: unknown): SignedClinicRevoked | null;
/** Why a signed revocation is not believed, or `null` when it is. */
export type ClinicRevokedProblem = 'shape' | 'signer' | 'signature';
/** Checks a revocation against the directory keys the app pins, offline. */
export declare function clinicRevokedProblem(signed: SignedClinicRevoked, trustedSigners: readonly string[]): ClinicRevokedProblem | null;
/**
 * The clinic keys whose listing has ended by `now`, each with the earliest moment one believed
 * revocation ended it. A revocation dated after `now` is held and not yet in force.
 */
export declare function endedClinics(statements: readonly SignedClinicRevoked[], trustedSigners: readonly string[], now?: number): ReadonlyMap<string, string>;
/**
 * The link form of a revocation, for the operator to hand to a closed clinic's patients: this
 * prefix and unpadded base64url JSON of the signer, the signature and the statement's fields in a
 * fixed order. `clinic-directory-cli.mjs link` prints the same.
 */
export declare const CLINIC_REVOKED_PREFIX = "tapp://clinic-revoked/1/";
export declare function encodeClinicRevokedLink(signed: SignedClinicRevoked): string;
/**
 * The revocation in a scanned, typed or tapped text, or null for anything else. Whitespace is
 * ignored and the prefix is matched without regard to case, as a clinic's code is. Not yet
 * believed: `clinicRevokedProblem` decides that.
 */
export declare function decodeClinicRevokedLink(input: string): SignedClinicRevoked | null;
