import {
  bytesToHex,
  concatBytes,
  ed25519,
  fromBase64,
  hexToBytes,
  hkdfSha256,
  seal,
  sha256,
  toBase64,
  tryOpen,
  utf8,
  x25519,
} from './deps.ts';
import { environment } from './environment.ts';
import type { DeviceIdentity } from './identity.ts';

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

const INFO = utf8('cosys/cohort-key/v1');
const SEED_BYTES = 32;
const NONCE_BYTES = 24;
const KEY_BYTES = 32;

const HEX_KEY = /^[0-9a-f]{64}$/;

/** What the seal is bound to: the cohort and the member, so it cannot be moved to another. */
const boundTo = (cohort: string, member: string) => utf8(`cohort-key/v1:${cohort}:${member}`);

function sealingKey(
  shared: Uint8Array,
  ephemeral: Uint8Array,
  memberX: Uint8Array,
  cohort: string,
  member: string,
): Uint8Array {
  const salt = sha256(concatBytes([ephemeral, memberX, boundTo(cohort, member)]));
  return hkdfSha256(shared, salt, INFO, KEY_BYTES);
}

/** Seals a cohort's seed for one member. `member` is their identity key, hex. */
export function sealCohortKey(cohortSeed: Uint8Array, member: string): SealedCohortKey {
  if (cohortSeed.length !== SEED_BYTES) throw new TypeError('a cohort seed is 32 bytes');
  if (!HEX_KEY.test(member)) throw new TypeError('a member is a 32-byte key, hex');
  const cohort = bytesToHex(ed25519.getPublicKey(cohortSeed));
  const memberX = x25519.fromEd25519Public(hexToBytes(member));
  const ephemeral = x25519.keygen(environment().random(32));
  const nonce = environment().random(NONCE_BYTES);
  const key = sealingKey(
    x25519.getSharedSecret(ephemeral.secretKey, memberX),
    ephemeral.publicKey,
    memberX,
    cohort,
    member,
  );
  return {
    v: 1,
    cohort,
    member,
    ephemeral: bytesToHex(ephemeral.publicKey),
    nonce: bytesToHex(nonce),
    sealed: toBase64(seal(key, nonce, cohortSeed, boundTo(cohort, member))),
  };
}

/**
 * The cohort's seed, when `identity` is the member it was sealed to, it opens, and the seed derives
 * the cohort it names; null otherwise. Never throws on what came off the wire.
 */
export function openCohortKey(
  handOver: SealedCohortKey,
  identity: DeviceIdentity,
): Uint8Array | null {
  try {
    const member = bytesToHex(identity.publicKey);
    if (handOver.v !== 1 || handOver.member !== member || !HEX_KEY.test(handOver.cohort))
      return null;
    const ephemeral = hexToBytes(handOver.ephemeral);
    const nonce = hexToBytes(handOver.nonce);
    if (ephemeral.length !== 32 || nonce.length !== NONCE_BYTES) return null;
    const memberX = x25519.fromEd25519Public(identity.publicKey);
    const key = sealingKey(
      x25519.getSharedSecret(x25519.fromEd25519Secret(identity.secretKey), ephemeral),
      ephemeral,
      memberX,
      handOver.cohort,
      member,
    );
    const seed = tryOpen(key, nonce, fromBase64(handOver.sealed), boundTo(handOver.cohort, member));
    if (seed === null || seed.length !== SEED_BYTES) return null;
    if (bytesToHex(ed25519.getPublicKey(seed)) !== handOver.cohort) return null;
    return seed;
  } catch {
    return null;
  }
}
