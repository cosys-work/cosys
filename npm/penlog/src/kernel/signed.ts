/**
 * What a sealed log signs, and how it checks it. An author is named by an Ed25519 public key, so any
 * device can check a record with nothing else at hand. Who is behind a key is for the caller's door.
 *
 * The signed bytes are deterministic CBOR, never the record's JSON.
 *
 * @module
 */

import { CBOR, type CborObject } from '@cosys/cbor';
import {
  bytesToHex,
  hexToBytes,
  sha256Hex,
  sign,
  signingPublicKey,
  verifySignature,
} from '@cosys/crypto';
import type { Rec, Relation } from '@cosys/meta';

/** Signs for one author. The key may be out of reach, in a phone's Keystore for one. */
export interface Signer {
  /** The author's Ed25519 public key, in lowercase hex. */
  readonly author: string;
  readonly sign: (message: Uint8Array) => Uint8Array | Promise<Uint8Array>;
}

/** Signs with an Ed25519 secret key held in memory, as `generateSigningKey` makes it. */
export const signerOf = (secretKey: Uint8Array): Signer => ({
  author: bytesToHex(signingPublicKey(secretKey)),
  sign: (message) => sign(message, secretKey),
});

export const HEX = /^[0-9a-f]{64}$/;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Text that UTF-8 can hold. Half a surrogate pair would be signed as another character. */
export const isText = (s: string): boolean => decoder.decode(encoder.encode(s)) === s;

function list(items: readonly CborObject[]): CborObject {
  const out = CBOR.Array();
  for (const x of items) out.add(x);
  return out;
}

type Open = Pick<Rec, 'concept' | 'author' | 'stamp'> & { readonly refs: readonly Relation[] };

/** What can be read of a record, and what it carries, as the bytes to sign. */
export const messageOf = (label: string, r: Open, ...carried: readonly CborObject[]): Uint8Array =>
  list([
    CBOR.String(label),
    CBOR.String(r.concept),
    CBOR.Bytes(hexToBytes(r.author)),
    CBOR.Int(r.stamp),
    list(r.refs.map((x) => list([CBOR.String(x.role), CBOR.String(x.target)]))),
    ...carried,
  ]).encode();

/** The id of a signed record. The signature is in it, so one id never stands for two records. */
export const signedId = (message: Uint8Array, signature: Uint8Array): string =>
  sha256Hex(CBOR.Array().add(CBOR.Bytes(message)).add(CBOR.Bytes(signature)).encode());

/** A check of an Ed25519 signature by the platform, such as Node's own. */
export type NativeCheck = (
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
) => boolean;

/**
 * Whether the author signed this. Libraries disagree about odd signatures, so ZIP-215 decides here and in Rust. A `native` check may only be stricter than that. Its yes is taken, and its no or its error is asked again.
 */
export function isSigned(
  author: string,
  message: Uint8Array,
  signature: Uint8Array,
  native?: NativeCheck,
): boolean {
  const key = hexToBytes(author);
  try {
    if (native?.(signature, message, key) === true) return true;
  } catch {
    // Not an answer.
  }
  return verifySignature(signature, message, key);
}
