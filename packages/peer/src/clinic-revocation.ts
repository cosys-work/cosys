import { ed25519, fromBase64, hexToBytes, toBase64, utf8 } from './deps.ts';
import { environment } from './environment.ts';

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

const CLINIC_REVOKED_CONTEXT = 'tapp-clinic-directory/revoked/v1';
const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;

/** The bytes the directory key signs: a context line, then every field as one JSON array. */
export function clinicRevokedBytes(statement: ClinicRevokedStatement): Uint8Array {
  return utf8(
    `${CLINIC_REVOKED_CONTEXT}\n${JSON.stringify([
      statement.version,
      statement.claim,
      statement.clinicKey,
      statement.revokedAt,
    ])}`,
  );
}

/**
 * A signed revocation read from anything (a stored row, a peer's offer, the service's answer), or
 * null when it is not one. Its shape only: `clinicRevokedProblem` decides whether it is believed.
 */
export function signedClinicRevokedOf(value: unknown): SignedClinicRevoked | null {
  if (typeof value !== 'object' || value === null) return null;
  const { statement, signer, signature } = value as Record<string, unknown>;
  if (typeof statement !== 'object' || statement === null) return null;
  const { version, claim, clinicKey, revokedAt } = statement as Record<string, unknown>;
  if (version !== 1 || claim !== 'revoked') return null;
  if (typeof clinicKey !== 'string' || typeof revokedAt !== 'string') return null;
  if (typeof signer !== 'string' || typeof signature !== 'string') return null;
  return { statement: { version, claim, clinicKey, revokedAt }, signer, signature };
}

/** Why a signed revocation is not believed, or `null` when it is. */
export type ClinicRevokedProblem = 'shape' | 'signer' | 'signature';

/** Checks a revocation against the directory keys the app pins, offline. */
export function clinicRevokedProblem(
  signed: SignedClinicRevoked,
  trustedSigners: readonly string[],
): ClinicRevokedProblem | null {
  const { statement } = signed;
  if (
    statement.version !== 1 ||
    statement.claim !== 'revoked' ||
    !HEX64.test(statement.clinicKey) ||
    Number.isNaN(Date.parse(statement.revokedAt))
  ) {
    return 'shape';
  }
  if (!HEX64.test(signed.signer) || !trustedSigners.includes(signed.signer)) return 'signer';
  if (!HEX128.test(signed.signature)) return 'signature';
  try {
    if (
      !ed25519.verify(
        hexToBytes(signed.signature),
        clinicRevokedBytes(statement),
        hexToBytes(signed.signer),
      )
    ) {
      return 'signature';
    }
  } catch {
    return 'signature';
  }
  return null;
}

/**
 * The clinic keys whose listing has ended by `now`, each with the earliest moment one believed
 * revocation ended it. A revocation dated after `now` is held and not yet in force.
 */
export function endedClinics(
  statements: readonly SignedClinicRevoked[],
  trustedSigners: readonly string[],
  now: number = environment().now(),
): ReadonlyMap<string, string> {
  const ended = new Map<string, string>();
  for (const signed of statements) {
    if (clinicRevokedProblem(signed, trustedSigners) !== null) continue;
    const { clinicKey, revokedAt } = signed.statement;
    if (Date.parse(revokedAt) > now) continue;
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

export function encodeClinicRevokedLink(signed: SignedClinicRevoked): string {
  const json = JSON.stringify([
    signed.signer,
    signed.signature,
    signed.statement.version,
    signed.statement.claim,
    signed.statement.clinicKey,
    signed.statement.revokedAt,
  ]);
  return (
    CLINIC_REVOKED_PREFIX +
    toBase64(utf8(json)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  );
}

/**
 * The revocation in a scanned, typed or tapped text, or null for anything else. Whitespace is
 * ignored and the prefix is matched without regard to case, as a clinic's code is. Not yet
 * believed: `clinicRevokedProblem` decides that.
 */
export function decodeClinicRevokedLink(input: string): SignedClinicRevoked | null {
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
    const fields = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    if (!Array.isArray(fields) || fields.length !== 6) return null;
    const [signer, signature, version, claim, clinicKey, revokedAt] = fields as unknown[];
    return signedClinicRevokedOf({
      signer,
      signature,
      statement: { version, claim, clinicKey, revokedAt },
    });
  } catch {
    return null;
  }
}
