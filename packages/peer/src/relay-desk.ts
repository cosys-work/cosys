import { bytesToHex, ed25519, toBase64 } from './deps.ts';
import { clinicEntryBytes, type SignedClinicEntry } from './clinic.ts';

/**
 * A desk's relay token (ADR-35 §11; PLAN M51-16): how one of a verified clinic's computers reaches
 * the relay, counted against its clinic's monthly allowance. A patient's phone keeps its release
 * token (`relay-access.ts`) and is never counted.
 *
 * ```text
 * token = "d1." base64url(clinicEntryBytes(entry)) "." signer "." signature "." hex(Ed25519(clinic seed, "cosys-relay-desk/d1\n" endpoint_id))
 * ```
 *
 * The relay holds the directory operator's public keys, as a phone does. It checks the operator's
 * signature over the entry's own bytes, and the entry's dates, and then the clinic key the entry
 * names signing this endpoint id: so the token is a verified clinic's, it names which, and it is
 * worth nothing for another endpoint. The relay reads the clinic key and the expiry out of the
 * bytes it verified (`packages/peer-relay/src/desk.rs`); both files test the same vector.
 */

export const RELAY_DESK_VERSION = 'd1';
const DESK_CONTEXT = 'cosys-relay-desk/d1';
const ENDPOINT_ID = /^[0-9a-f]{64}$/;

const base64url = (bytes: Uint8Array) => toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The bytes the clinic key signs for one endpoint. */
export function relayDeskBytes(endpointId: string): Uint8Array {
  return new TextEncoder().encode(`${DESK_CONTEXT}\n${endpointId}`);
}

/** The token one of the clinic's computers presents to the relay for its endpoint. */
export function relayDeskToken(clinicSeed: Uint8Array, endpointId: string, signed: SignedClinicEntry): string {
  if (!ENDPOINT_ID.test(endpointId)) throw new Error('an endpoint id is 64 lowercase hex');
  if (bytesToHex(ed25519.getPublicKey(clinicSeed)) !== signed.entry.clinicKey) throw new Error('the entry is another clinic’s');
  const proof = bytesToHex(ed25519.sign(relayDeskBytes(endpointId), clinicSeed));
  return `${RELAY_DESK_VERSION}.${base64url(clinicEntryBytes(signed.entry))}.${signed.signer}.${signed.signature}.${proof}`;
}
