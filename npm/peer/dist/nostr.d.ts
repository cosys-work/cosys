import type { DeviceIdentity } from './identity.js';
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
export declare const NOSTR_KIND: {
    readonly text: 1;
    readonly deletion: 5;
};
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
/**
 * The public posts app's Nostr secret key (ADR-25 §2). HKDF over that app's own identity seed
 * with a salt of its own, so it is no other key's bytes; tried again with the next counter in the vanishing case that the output is
 * zero or past the group order.
 */
export declare function nostrSecretKey(identity: DeviceIdentity): Uint8Array;
/** The Nostr public key, x-only, as lowercase hex: what NIP-01 calls `pubkey`. */
export declare function nostrPublicKey(identity: DeviceIdentity): string;
/**
 * Text as NIP-01 serialises it. NIP-01 escapes only line feed, carriage return, tab, backspace,
 * form feed, quote and backslash and writes everything else verbatim, where `JSON.stringify`
 * escapes every other control character and any lone surrogate. So those are taken out before
 * signing, and on the text that is left the two agree byte for byte.
 */
export declare function nostrSafeText(text: string): string;
/** NIP-01's id: SHA-256 of `[0, pubkey, created_at, kind, tags, content]` with no whitespace. */
export declare function nostrEventId(event: Omit<NostrEvent, 'id' | 'sig'>): string;
/** Signs one event as this phone. `createdAt` is in seconds, as NIP-01 counts. */
export declare function signNostrEvent(identity: DeviceIdentity, draft: {
    readonly kind: NostrKind;
    readonly createdAt: number;
    readonly tags?: readonly (readonly string[])[];
    readonly content: string;
}): NostrEvent;
/** A text note: the post's words and nothing else. */
export declare function nostrTextNote(identity: DeviceIdentity, text: string, createdAt: number): NostrEvent;
/**
 * NIP-09's deletion request for events this phone signed. Relays may honour it or not, which is
 * why the bridge's receipt says so and the consent text says it first (ADR-22 §5).
 */
export declare function nostrDeletion(identity: DeviceIdentity, eventIds: readonly string[], createdAt: number): NostrEvent;
/** Whether an event is well formed, its id is its content's, and its author signed it. */
export declare function verifyNostrEvent(event: NostrEvent): boolean;
/**
 * A Nostr public key from what people share: an `npub1…` address (NIP-19, bech32) or the key as
 * 64 hex characters. Null for anything else, a checksum that fails included. For the accounts a
 * patient adds by hand (founder, 2026-10-24).
 */
export declare function nostrKeyFrom(text: string): string | null;
/** A Nostr key as the `npub1…` address people share (NIP-19), for showing an added account. */
export declare function npubOf(keyHex: string): string;
