import type { DeviceIdentity } from './identity.js';
/**
 * **A cohort's key, handed to one member** (ADR-24 §2 as amended 2026-11-11, founder: the
 * hand-over goes to the member's own key).
 *
 * A holder of a family's key lets another member manage the family by sending them the key's
 * seed, sealed to that member's own peer key and to no other: an ephemeral X25519 key agrees a
 * secret with the member's Ed25519 identity key, converted to X25519 (`x25519.fromEd25519Public`),
 * and the seed is sealed under a key derived from that secret. Nothing is exchanged first, and the
 * member opens it with their identity alone, so a phone restored from a `.tappbak` opens it too.
 *
 * The sealed seed is its own proof: a hand-over opens only when the seed it holds derives the
 * cohort key it names, which only a holder of that key could have sealed. Who may send one, and
 * whom to, is the route's and the arrival's to decide (`@cosys/posts`, the app); this module only
 * seals and opens.
 */
/** The hand-over as it travels, every field text. */
export interface SealedCohortKey {
    readonly v: 1;
    /** The cohort's public key, hex: the family it is the key of. */
    readonly cohort: string;
    /** The member's identity key, hex: the only key that opens it. */
    readonly member: string;
    /** The sender's ephemeral X25519 public key, hex. */
    readonly ephemeral: string;
    /** The XChaCha20-Poly1305 nonce, hex. */
    readonly nonce: string;
    /** The sealed 32-byte seed, base64. */
    readonly sealed: string;
}
/** Seals a cohort's seed for one member. `member` is their identity key, hex. */
export declare function sealCohortKey(cohortSeed: Uint8Array, member: string): SealedCohortKey;
/**
 * The cohort's seed, when `identity` is the member it was sealed to, it opens, and the seed derives
 * the cohort it names; null otherwise. Never throws on what came off the wire.
 */
export declare function openCohortKey(handOver: SealedCohortKey, identity: DeviceIdentity): Uint8Array | null;
