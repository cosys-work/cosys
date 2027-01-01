/**
 * **The mailbox's receipt stamp** (ADR-37 §15 as amended 2027-01-01 in TApp, call B20): the service's
 * word that it held a frame's digest at a time on its own clock, signed with its own Ed25519 key.
 *
 * A sender asks for a stamp over the SHA-256 of a sealed frame before it deposits it, and keeps the
 * stamp beside the frame. The receiver checks it against the key the service's directory record names
 * and the digest of the frame it collected, and dates every row in the frame no later than the stamp:
 * a row its writer backdated is dated by when the mailbox first held it. The service reads nothing of
 * the frame; a stamp over any digest says only that somebody held those bytes by then.
 *
 * @module
 */
import { Buffer } from 'node:buffer';
/** What a stamp's signature covers, before the digest and the time. */
export declare const STAMP_CONTEXT = "cosys/mailbox-stamp/v1";
/** The most digests one request stamps. */
export declare const MAX_STAMPS_PER_REQUEST = 64;
/** One stamp: the frame's digest, the service's time, its key and its signature, all lowercase hex. */
export interface MailboxStamp {
    readonly digest: string;
    readonly at: string;
    readonly key: string;
    readonly signature: string;
}
/** The bytes a stamp's signature covers. */
export declare function stampMessage(digest: string, at: string): Buffer;
/** A signer over one 32-byte Ed25519 seed: its public key, and a stamp for a digest at a time. */
export interface Stamper {
    readonly key: string;
    stamp(digest: string, at: string): MailboxStamp;
}
export declare function createStamper(seed: Uint8Array): Stamper;
/** Whether `value` is a stamp over `digest` that verifies under `key`, the key the directory names. */
export declare function verifyMailboxStamp(value: unknown, digest: string, key: string): value is MailboxStamp;
/** The digests a `POST /stamp` body names, or null when it names none or any that is not one. */
export declare function stampRequestDigests(body: unknown): readonly string[] | null;
