import { type SignedClinicEntry } from './clinic.js';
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
export declare const RELAY_DESK_VERSION = "d1";
/** The bytes the clinic key signs for one endpoint. */
export declare function relayDeskBytes(endpointId: string): Uint8Array;
/** The token one of the clinic's computers presents to the relay for its endpoint. */
export declare function relayDeskToken(clinicSeed: Uint8Array, endpointId: string, signed: SignedClinicEntry): string;
