import {
  bytesToHex,
  hexToBytes,
  hkdfSha256,
  isSchnorrSecretKey,
  schnorrPublicKey,
  schnorrSign,
  schnorrVerify,
  sha256,
  utf8,
} from './deps.ts';
import type { DeviceIdentity } from './identity.ts';

/**
 * **A patient's Nostr face: events the phone signs, and nobody else** (founder, 2026-10-24;
 * ADR-22 §5 as amended, ADR-03's primitive table).
 *
 * The phone derives a secp256k1 key from its identity seed, under a label of its own, and signs
 * each NIP-01 event with it (BIP-340 Schnorr) before the event is sealed for the operator's
 * Nostr bridge. The bridge relays what the phone signed and can sign nothing itself, so it can
 * pass an event on or withhold it, and never post as the patient. A phone restored from a
 * `.tappbak` derives the same key and keeps the same Nostr identity.
 *
 * Only the words travel (founder, 2026-10-24: text only): a post's photographs stay in the
 * circle, so an event's content is the post's text with its attachment references taken out.
 *
 * *Amended 2026-10-30 (founder; ADR-22 §5 as amended, ADR-25 §2):* **no health app signs here.**
 * The outward face left TApp for the public posts app, which has an identity of its own and
 * derives its Nostr key from that seed under its own salt, `cosys-public/nostr/v1`. The salt of
 * 2026-10-24, `tapp-nostr/key/v1`, is retired with the derivation from a health seed, and so is
 * the binding proof that put the key in a directory record (`directory.ts`). The verifier and
 * the event shapes stay: the operator's Nostr bridge checks every event it relays, and reads
 * notes in.
 *
 * @module
 */

/** NIP-01's text note, and NIP-09's deletion request. The only kinds signed here. */
export const NOSTR_KIND = { text: 1, deletion: 5 } as const;

export type NostrKind = (typeof NOSTR_KIND)[keyof typeof NOSTR_KIND];

/** A signed NIP-01 event, as it goes to a relay. Keys and ids are lowercase hex. */
export interface NostrEvent {
  readonly id: string;
  readonly pubkey: string;
  readonly created_at: number;
  readonly kind: number;
  readonly tags: readonly (readonly string[])[];
  readonly content: string;
  readonly sig: string;
}

const KEY_SALT = utf8('cosys-public/nostr/v1');

/**
 * The public posts app's Nostr secret key (ADR-25 §2). HKDF over that app's own identity seed
 * with a salt of its own, so it is no other key's bytes; tried again with the next counter in the vanishing case that the output is
 * zero or past the group order.
 */
export function nostrSecretKey(identity: DeviceIdentity): Uint8Array {
  for (let attempt = 0; attempt < 256; attempt += 1) {
    const candidate = hkdfSha256(identity.secretKey, KEY_SALT, utf8(`attempt/${attempt}`), 32);
    if (isSchnorrSecretKey(candidate)) return candidate;
  }
  throw new Error('no usable Nostr key from this seed');
}

/** The Nostr public key, x-only, as lowercase hex: what NIP-01 calls `pubkey`. */
export function nostrPublicKey(identity: DeviceIdentity): string {
  return bytesToHex(schnorrPublicKey(nostrSecretKey(identity)));
}

/**
 * Text as NIP-01 serialises it. NIP-01 escapes only line feed, carriage return, tab, backspace,
 * form feed, quote and backslash and writes everything else verbatim, where `JSON.stringify`
 * escapes every other control character and any lone surrogate. So those are taken out before
 * signing, and on the text that is left the two agree byte for byte.
 */
export function nostrSafeText(text: string): string {
  // eslint-disable-next-line no-control-regex
  const controls = /[\u0000-\u0007\u000b\u000e-\u001f\u007f]/g;
  const surrogates = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
  return text.replace(controls, '').replace(surrogates, '');
}

/** NIP-01's id: SHA-256 of `[0, pubkey, created_at, kind, tags, content]` with no whitespace. */
export function nostrEventId(event: Omit<NostrEvent, 'id' | 'sig'>): string {
  const serial = JSON.stringify([
    0,
    event.pubkey,
    event.created_at,
    event.kind,
    event.tags,
    event.content,
  ]);
  return bytesToHex(sha256(utf8(serial)));
}

/** Signs one event as this phone. `createdAt` is in seconds, as NIP-01 counts. */
export function signNostrEvent(
  identity: DeviceIdentity,
  draft: {
    readonly kind: NostrKind;
    readonly createdAt: number;
    readonly tags?: readonly (readonly string[])[];
    readonly content: string;
  },
): NostrEvent {
  const secretKey = nostrSecretKey(identity);
  const unsigned = {
    pubkey: bytesToHex(schnorrPublicKey(secretKey)),
    created_at: Math.floor(draft.createdAt),
    kind: draft.kind,
    tags: (draft.tags ?? []).map((tag) => tag.map(nostrSafeText)),
    content: nostrSafeText(draft.content),
  };
  const id = nostrEventId(unsigned);
  return { id, ...unsigned, sig: bytesToHex(schnorrSign(hexToBytes(id), secretKey)) };
}

/** A text note: the post's words and nothing else. */
export function nostrTextNote(
  identity: DeviceIdentity,
  text: string,
  createdAt: number,
): NostrEvent {
  return signNostrEvent(identity, { kind: NOSTR_KIND.text, createdAt, content: text });
}

/**
 * NIP-09's deletion request for events this phone signed. Relays may honour it or not, which is
 * why the bridge's receipt says so and the consent text says it first (ADR-22 §5).
 */
export function nostrDeletion(
  identity: DeviceIdentity,
  eventIds: readonly string[],
  createdAt: number,
): NostrEvent {
  return signNostrEvent(identity, {
    kind: NOSTR_KIND.deletion,
    createdAt,
    tags: [...eventIds.map((id) => ['e', id]), ['k', String(NOSTR_KIND.text)]],
    content: '',
  });
}

const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;

/** Whether an event is well formed, its id is its content's, and its author signed it. */
export function verifyNostrEvent(event: NostrEvent): boolean {
  if (
    !HEX64.test(event.id) ||
    !HEX64.test(event.pubkey) ||
    !HEX128.test(event.sig) ||
    !Number.isInteger(event.created_at) ||
    !Number.isInteger(event.kind) ||
    typeof event.content !== 'string' ||
    !Array.isArray(event.tags) ||
    !event.tags.every((tag) => Array.isArray(tag) && tag.every((part) => typeof part === 'string'))
  ) {
    return false;
  }
  if (nostrEventId(event) !== event.id) return false;
  return schnorrVerify(hexToBytes(event.sig), hexToBytes(event.id), hexToBytes(event.pubkey));
}

const BECH32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

function polymod(values: readonly number[]): number {
  const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let check = 1;
  for (const value of values) {
    const top = check >>> 25;
    check = ((check & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i += 1) if ((top >>> i) & 1) check ^= generators[i]!;
  }
  return check >>> 0;
}

/**
 * A Nostr public key from what people share: an `npub1…` address (NIP-19, bech32) or the key as
 * 64 hex characters. Null for anything else, a checksum that fails included. For the accounts a
 * patient adds by hand (founder, 2026-10-24).
 */
export function nostrKeyFrom(text: string): string | null {
  const input = text
    .trim()
    .toLowerCase()
    .replace(/^nostr:/, '');
  if (HEX64.test(input)) return input;
  const separator = input.lastIndexOf('1');
  if (separator < 1 || input.slice(0, separator) !== 'npub' || input.length > 90) return null;
  const data: number[] = [];
  for (const char of input.slice(separator + 1)) {
    const value = BECH32.indexOf(char);
    if (value === -1) return null;
    data.push(value);
  }
  if (data.length < 6) return null;
  const hrp = [...'npub'].map((char) => char.charCodeAt(0));
  const expanded = [...hrp.map((code) => code >> 5), 0, ...hrp.map((code) => code & 31), ...data];
  if (polymod(expanded) !== 1) return null;
  // Five-bit groups to bytes, the six checksum groups left off.
  let accumulator = 0;
  let bits = 0;
  const bytes: number[] = [];
  for (const value of data.slice(0, -6)) {
    accumulator = (accumulator << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((accumulator >> bits) & 0xff);
    }
  }
  if (bits >= 5 || ((accumulator << (8 - bits)) & 0xff) !== 0 || bytes.length !== 32) return null;
  return bytesToHex(Uint8Array.from(bytes));
}

/** A Nostr key as the `npub1…` address people share (NIP-19), for showing an added account. */
export function npubOf(keyHex: string): string {
  if (!HEX64.test(keyHex)) throw new Error('a Nostr key is 64 hex characters');
  const groups: number[] = [];
  let accumulator = 0;
  let bits = 0;
  for (const byte of hexToBytes(keyHex)) {
    accumulator = (accumulator << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      groups.push((accumulator >> bits) & 31);
    }
  }
  if (bits > 0) groups.push((accumulator << (5 - bits)) & 31);
  const hrp = [...'npub'].map((char) => char.charCodeAt(0));
  const expanded = [...hrp.map((code) => code >> 5), 0, ...hrp.map((code) => code & 31), ...groups];
  const check = polymod([...expanded, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = [0, 1, 2, 3, 4, 5].map((i) => (check >> (5 * (5 - i))) & 31);
  return `npub1${[...groups, ...checksum].map((value) => BECH32[value]).join('')}`;
}
