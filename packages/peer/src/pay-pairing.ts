import {
  bytesToHex,
  ed25519,
  fromBase64,
  hexToBytes,
  hkdfSha256,
  sha256,
  toBase64,
  utf8,
} from './deps.ts';
import {
  MAX_PAIRING_NAME_BYTES,
  PAIRING_NONCE_BYTES,
  PAIRING_URI_PREFIX,
  codeFrom,
} from './pairing.ts';

/**
 * The payer pairing (ADR-28 §10, call 12): how a person who asks and a person who pays prove to
 * each other who they are, across apps that share no identity.
 *
 * The substrate never learns that a mother in TApp and a son in SOMA are related. They pair, the
 * way a caregiver pairs (ADR-18 §4), for **one payment relationship**, and each side holds a key
 * for that relationship alone. The co-signed request names his key (`payerKey`), and the bridge
 * opens a payment only on an `open` it signed (ADR-28 §9).
 *
 * ## The same three messages, with a purpose of their own
 *
 * The invite, the reply and the reveal are `pairing.ts`'s, in its string format (the prefix,
 * base64url, the 4-byte checksum), under three **version bytes of their own** (9, 6, 7). So a
 * caregiver pairing's reader (`decodePairingMessage`) refuses every one of them, and this file's
 * reader refuses every caregiver message: a payment invite can never be read as a caregiver
 * pairing, nor the other way round. Each carries the relationship's id, which the actor mints,
 * and which both sides' keys are derived under. The commitment and the code have contexts of
 * their own (`cosys/pay-commit/v1`, `cosys/pay-confirm/v1`) and bind the id too, so a code from
 * one relationship never matches another's.
 *
 * - **invite** (the actor): her relationship key, the id, a commitment to her nonce, her name.
 * - **reply** (the payer): his relationship key, the id, his nonce, his name.
 * - **reveal** (the actor): the id and her nonce, sent once the reply has arrived.
 *
 * The code is **six digits and no pictures** (ADR-18 §4.6, ADR-28 §10 as amended 2026-12-17),
 * from both keys, the id and both nonces: the digits `pairing.ts`'s `codeFrom` takes from that
 * digest, read aloud and compared on a call. A name is shown beside them, never instead of them.
 *
 * ## The key, for this relationship only
 *
 * `HKDF-SHA256(seed, salt, "relationship/" + id)` → an Ed25519 secret. Each app derives it from
 * its own seed under its own salt: TApp under `tapp-peer/pay/v1` (`TAPP_PAY_SALT`), SOMA's
 * kernel under `cosys-public/pay/v1`. It is never a unit key, a Nostr key or a health identity,
 * it is never published, and a different relationship gives a different key.
 *
 * ## When the payer is already her caregiver
 *
 * No second invite (ADR-28 §10.1). The relationship's id is derived from the two identity keys
 * the caregiver pairing confirmed (`caregiverRelationshipId`), each side derives its relationship
 * key under it, and the payer's key reaches her over that pairing in a statement his identity
 * key signs (`signPayKey`), which her phone checks against the key she already confirmed.
 *
 * Vectors: `pay-pairing-vectors-v1.json`, from Node's own crypto (`scripts/lib/pay-pairing-code.mjs`),
 * held here and in SOMA's kernel (`pay.rs`).
 * @module
 */

// The first byte under `tapp://pair/1/` is shared with `pairing.ts`, whose table lists every one.
// No byte is shared (ADR-28 §10 as amended 2026-12-17, the founder's call "Move pay to free
// bytes"): the invite took 9, the first free one, where it had shared 5 with the session invite.
const PAY_INVITE_VERSION = 9;
const PAY_REPLY_VERSION = 6;
const PAY_REVEAL_VERSION = 7;
const CHECKSUM_BYTES = 4;
const COMMITMENT_BYTES = 16;
/** A payment relationship's id: sixteen random bytes the actor mints. */
export const RELATIONSHIP_ID_BYTES = 16;

const PAY_COMMIT_CONTEXT = utf8('cosys/pay-commit/v1');
const PAY_CONFIRM_CONTEXT = utf8('cosys/pay-confirm/v1');
const CAREGIVER_RELATIONSHIP_CONTEXT = utf8('cosys/pay-caregiver/v1');
const PAY_KEY_CONTEXT = 'cosys/pay-key/v1';

/** TApp's salt for a relationship key. SOMA's is `cosys-public/pay/v1`, in its kernel. */
export const TAPP_PAY_SALT = 'tapp-peer/pay/v1';

/** One of the three messages of a payer pairing. Keys, ids, nonces and commitments are lowercase hex. */
export type PayPairingMessage =
  | {
      readonly kind: 'pay-invite';
      readonly actor: string;
      readonly relationship: string;
      readonly commitment: string;
      readonly name: string;
    }
  | {
      readonly kind: 'pay-reply';
      readonly payer: string;
      readonly relationship: string;
      readonly nonce: string;
      readonly name: string;
    }
  | { readonly kind: 'pay-reveal'; readonly relationship: string; readonly nonce: string };

/** Encodes a payer pairing message. Throws on a field that is not hex of its length, or a long name. */
export function encodePayPairingMessage(message: PayPairingMessage): string {
  const parts: Uint8Array[] = [];
  switch (message.kind) {
    case 'pay-invite':
      parts.push(
        Uint8Array.of(PAY_INVITE_VERSION),
        fixedHex(message.actor, 32, 'a relationship key'),
        fixedHex(message.relationship, RELATIONSHIP_ID_BYTES, 'a relationship id'),
        fixedHex(message.commitment, COMMITMENT_BYTES, 'a commitment'),
        nameBytes(message.name),
      );
      break;
    case 'pay-reply':
      parts.push(
        Uint8Array.of(PAY_REPLY_VERSION),
        fixedHex(message.payer, 32, 'a relationship key'),
        fixedHex(message.relationship, RELATIONSHIP_ID_BYTES, 'a relationship id'),
        fixedHex(message.nonce, PAIRING_NONCE_BYTES, 'a pairing nonce'),
        nameBytes(message.name),
      );
      break;
    case 'pay-reveal':
      parts.push(
        Uint8Array.of(PAY_REVEAL_VERSION),
        fixedHex(message.relationship, RELATIONSHIP_ID_BYTES, 'a relationship id'),
        fixedHex(message.nonce, PAIRING_NONCE_BYTES, 'a pairing nonce'),
      );
      break;
  }
  const body = concat(parts);
  return PAIRING_URI_PREFIX + base64Url(concat([body, sha256(body).subarray(0, CHECKSUM_BYTES)]));
}

/**
 * Reads a payer pairing message somebody pasted or scanned, or null: for a truncated paste, a
 * caregiver message, or anything else. Whitespace is stripped and the prefix's case ignored, as
 * `decodePairingMessage` does.
 */
export function decodePayPairingMessage(input: string): PayPairingMessage | null {
  const trimmed = input.replace(/\s+/g, '');
  const rest =
    trimmed.slice(0, PAIRING_URI_PREFIX.length).toLowerCase() === PAIRING_URI_PREFIX
      ? trimmed.slice(PAIRING_URI_PREFIX.length)
      : trimmed;
  if (rest.length === 0 || !/^[A-Za-z0-9_-]+$/.test(rest)) return null;
  let payload: Uint8Array;
  try {
    payload = fromBase64Url(rest);
  } catch {
    return null;
  }
  if (payload.length < 1 + CHECKSUM_BYTES) return null;
  const body = payload.subarray(0, payload.length - CHECKSUM_BYTES);
  const expected = sha256(body).subarray(0, CHECKSUM_BYTES);
  const checksum = payload.subarray(payload.length - CHECKSUM_BYTES);
  for (let i = 0; i < CHECKSUM_BYTES; i += 1) if (checksum[i] !== expected[i]) return null;

  const hex = (from: number, length: number) => bytesToHex(body.subarray(from, from + length));
  const named = (at: number): string | null => {
    const length = body[at];
    if (length === undefined || length > MAX_PAIRING_NAME_BYTES) return null;
    const bytes = body.subarray(at + 1);
    if (bytes.length !== length) return null;
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return null;
    }
  };

  switch (body[0]) {
    case PAY_INVITE_VERSION: {
      if (body.length < 1 + 32 + 16 + 16 + 1) return null;
      const name = named(65);
      return name === null
        ? null
        : {
            kind: 'pay-invite',
            actor: hex(1, 32),
            relationship: hex(33, 16),
            commitment: hex(49, 16),
            name,
          };
    }
    case PAY_REPLY_VERSION: {
      if (body.length < 1 + 32 + 16 + 16 + 1) return null;
      const name = named(65);
      return name === null
        ? null
        : {
            kind: 'pay-reply',
            payer: hex(1, 32),
            relationship: hex(33, 16),
            nonce: hex(49, 16),
            name,
          };
    }
    case PAY_REVEAL_VERSION:
      return body.length === 1 + 16 + 16
        ? { kind: 'pay-reveal', relationship: hex(1, 16), nonce: hex(17, 16) }
        : null;
    default:
      return null;
  }
}

/** The commitment a payer invite carries: to the actor's nonce, bound to her key and the relationship. */
export function payCommitment(actor: string, relationship: string, nonce: string): string {
  const material = concat([
    PAY_COMMIT_CONTEXT,
    fixedHex(actor, 32, 'a relationship key'),
    fixedHex(relationship, RELATIONSHIP_ID_BYTES, 'a relationship id'),
    fixedHex(nonce, PAIRING_NONCE_BYTES, 'a pairing nonce'),
  ]);
  return bytesToHex(sha256(material).subarray(0, COMMITMENT_BYTES));
}

/** Whether a revealed nonce opens the commitment the invite carried. The payer's check. */
export function opensPayCommitment(
  invite: Extract<PayPairingMessage, { kind: 'pay-invite' }>,
  reveal: Extract<PayPairingMessage, { kind: 'pay-reveal' }>,
): boolean {
  return (
    invite.relationship === reveal.relationship &&
    payCommitment(invite.actor, invite.relationship, reveal.nonce) === invite.commitment
  );
}

/** What both phones show to confirm a payer pairing: six digits, and no pictures (ADR-18 §4.6). */
export interface PayCode {
  /** Six digits, zero-padded, as a string: `'048213'` is not 48 213. */
  readonly digits: string;
}

/** The code both phones show: from both relationship keys, the relationship and both nonces. */
export function payConfirmation(input: {
  readonly actor: string;
  readonly payer: string;
  readonly relationship: string;
  readonly actorNonce: string;
  readonly payerNonce: string;
}): PayCode {
  if (input.actor === input.payer) throw new RangeError('a payer pairing needs two different keys');
  const { digits } = codeFrom(
    sha256(
      concat([
        PAY_CONFIRM_CONTEXT,
        fixedHex(input.actor, 32, 'a relationship key'),
        fixedHex(input.payer, 32, 'a relationship key'),
        fixedHex(input.relationship, RELATIONSHIP_ID_BYTES, 'a relationship id'),
        fixedHex(input.actorNonce, PAIRING_NONCE_BYTES, 'a pairing nonce'),
        fixedHex(input.payerNonce, PAIRING_NONCE_BYTES, 'a pairing nonce'),
      ]),
    ),
  );
  return { digits };
}

/** The Ed25519 secret for one relationship, from an app's seed under that app's salt. */
export function relationshipSecret(
  seed: Uint8Array,
  salt: string,
  relationship: string,
): Uint8Array {
  if (seed.length !== 32) throw new TypeError('a seed is 32 bytes');
  fixedHex(relationship, RELATIONSHIP_ID_BYTES, 'a relationship id');
  return hkdfSha256(seed, utf8(salt), utf8(`relationship/${relationship}`), 32);
}

/** The public relationship key, hex, for a relationship secret. */
export function relationshipKey(secret: Uint8Array): string {
  return bytesToHex(ed25519.getPublicKey(secret));
}

/**
 * The relationship id for a payer who is already the actor's caregiver: from the two identity
 * keys their caregiver pairing confirmed, sorted, so both phones derive it alone.
 */
export function caregiverRelationshipId(a: string, b: string): string {
  if (a === b) throw new RangeError('a payer pairing needs two different keys');
  const [first, second] = a < b ? [a, b] : [b, a];
  const digest = sha256(
    concat([
      CAREGIVER_RELATIONSHIP_CONTEXT,
      fixedHex(first, 32, 'an identity key'),
      fixedHex(second, 32, 'an identity key'),
    ]),
  );
  return bytesToHex(digest.subarray(0, RELATIONSHIP_ID_BYTES));
}

/** The bytes a caregiver's identity key signs to hand over his relationship key. */
function payKeyMessage(relationship: string, payer: string): Uint8Array {
  return utf8(`${PAY_KEY_CONTEXT}\n${relationship}\n${payer}`);
}

/** The caregiver's statement of his relationship key, signed with his identity key (base64). */
export function signPayKey(
  relationship: string,
  payer: string,
  identitySecret: Uint8Array,
): string {
  return toBase64(ed25519.sign(payKeyMessage(relationship, payer), identitySecret));
}

/** Whether a caregiver's statement of his relationship key is signed by the identity she confirmed. */
export function verifyPayKey(
  relationship: string,
  payer: string,
  signature: string,
  identity: string,
): boolean {
  try {
    return ed25519.verify(
      fromBase64(signature),
      payKeyMessage(relationship, payer),
      hexToBytes(identity),
    );
  } catch {
    return false;
  }
}

function nameBytes(name: string): Uint8Array {
  const bytes = utf8(name.trim());
  if (bytes.length > MAX_PAIRING_NAME_BYTES)
    throw new RangeError(`a pairing name is at most ${MAX_PAIRING_NAME_BYTES} bytes`);
  return concat([Uint8Array.of(bytes.length), bytes]);
}

function fixedHex(value: string, length: number, what: string): Uint8Array {
  if (!new RegExp(`^[0-9a-f]{${length * 2}}$`).test(value))
    throw new TypeError(`${what} is ${length} bytes as lowercase hex`);
  return hexToBytes(value);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function base64Url(bytes: Uint8Array): string {
  return toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/');
  return fromBase64(padded + '='.repeat((4 - (padded.length % 4)) % 4));
}
