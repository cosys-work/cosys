import { type ByteReader } from './deps.js';
import type { HandshakeHalf } from './identity.js';
import { MESSAGE_TYPE, type BatchBody, type Message, type SyncEntry } from './messages.js';
/**
 * The session on the wire: `.tappbak`, made appendable.
 *
 * ADR-14 §3 does not invent a format, and neither does this file. A session is shaped exactly
 * like a container — a plaintext header that is also the associated data, then chunk-sealed
 * frames — because ADR-03 §Revisit already said what sync would need: *"a container that can
 * be appended to rather than rewritten"*. What changes is only what the header holds
 * (a handshake instead of KDF parameters, since a peer session has no passphrase to stretch)
 * and what the sealed bytes carry (messages instead of a tar).
 *
 *     "TAPPSYN\n"          8 bytes, the same courtesy the container extends a file picker
 *     uint32be helloLen
 *     hello JSON           plaintext, and half of the AAD for every sealed chunk
 *     sealed frames        src/lib/crypto/stream.ts, unchanged
 *
 * Both sides send that header, and the AAD is the hash of the two of them together
 * (`identity.ts`), so neither half can be lifted into another session.
 *
 * **One thing the container does that a session must not.** `openStream` throws when the
 * bytes stop before the final chunk — for a backup that is right, because "a partial restore
 * that looks complete is the worst outcome available here". For a sync it is the *expected*
 * ending: a phone goes through a tunnel mid-transfer. So the session reader yields every
 * message that opened cleanly and *then* throws, and `session.ts` treats the throw as "the
 * call dropped" rather than "discard what arrived". The ULID merge is what makes that safe:
 * everything already applied is idempotent, and the next session asks again from its cursor.
 */
export declare const SESSION_MAGIC: Uint8Array;
export declare const SESSION_FORMAT = 1;
/**
 * A message is one sealed chunk, so a message is bounded by what a chunk holds.
 *
 * `STREAM_CHUNK_BYTES` is 64 KiB and `openStream` refuses a frame larger than that plus a
 * tag, which is the container's defence against a file that claims a 4 GB chunk. Sync inherits
 * the bound rather than arguing with it: `session.ts` fills batches up to `MAX_BATCH_BYTES`
 * and reads attachments in pieces that fit, and `packBatch` splits what still comes out larger.
 */
export declare const MAX_MESSAGE_BYTES: number;
/** Leaves room for a row that turns out larger than the estimate that admitted it. */
export declare const MAX_BATCH_BYTES: number;
/**
 * What a row costs inside an encoded batch, in the unit `MAX_MESSAGE_BYTES` is measured in.
 *
 * UTF-8 bytes, as `encodeMessage` writes them, plus one for the comma. The batch budget used to
 * count `JSON.stringify(row).length`, which is UTF-16 code units: equal to bytes for ASCII and a
 * third of them for Devanagari, so a batch of Nepali notes passed the 48 KiB check and then
 * failed to encode at three times the size (2026-10-16, the review of PR #121).
 */
export declare function wireRowBytes(row: unknown): number;
export type SessionRole = 'initiator' | 'responder';
export interface Handshake {
    readonly sessionId: string;
    readonly role: SessionRole;
    readonly half: HandshakeHalf;
    /** The exact bytes as they went over the wire — the transcript's input. */
    readonly bytes: Uint8Array;
}
/**
 * The handshake as it goes over the wire: this side's hello, with the session id and its role,
 * as JSON in a fixed key order so both sides hash the same bytes.
 */
export declare function encodeHandshake(options: {
    readonly sessionId: string;
    readonly role: SessionRole;
    readonly half: HandshakeHalf;
}): Uint8Array;
export declare function frameHandshake(helloBytes: Uint8Array): Uint8Array;
/** Reads one side's header off a stream and leaves the sealed frames unread. */
export declare function readHandshake(reader: ByteReader): Promise<Handshake>;
/** Whether a message is small enough to send: one that is not would end the session it is in. */
export declare function fitsMessage(message: Message): boolean;
/**
 * A batch as the messages that carry it, each small enough to send. What the rows need beside them
 * (`needs`, asked of the rows each message ends up with) always goes; what merely travels along
 * (`beside`) goes as room allows. A batch still too large is halved, and a row that does not fit a
 * message by itself can never be sent: it is named in `tooLarge` and the others go without it.
 */
export declare function packBatch(body: Omit<BatchBody, 'rows' | 'entries'> & {
    readonly rows: readonly SyncEntry[];
}, needs?: (rows: readonly SyncEntry[]) => readonly unknown[], beside?: readonly unknown[]): {
    readonly messages: readonly BatchMessage[];
    readonly tooLarge: readonly string[];
};
type BatchMessage = Extract<Message, {
    readonly type: typeof MESSAGE_TYPE.batch;
}>;
/** `uint8 type | uint32be length | body`, inside the sealed stream. */
export declare function encodeMessage(message: Message): Uint8Array;
/**
 * Seals messages into container frames — one chunk per message, flushed as it is written.
 *
 * This is the one place the spike could not reuse `sealStream`, and the reason is worth
 * recording rather than working around. `sealStream` is a **batch** sealer: it rechunks its
 * input to 64 KiB and holds one chunk back, because a backup must mark its last chunk and
 * which chunk is last "is only knowable once the next one fails to arrive". Both properties
 * are right for a file and fatal for a conversation — the first message of a session is a
 * question, and a sealer that will not emit it until 64 KiB have accumulated behind it means
 * both phones sit waiting for an answer to a question neither has sent. The loopback suite
 * deadlocked on exactly that, in the first test written.
 *
 * So: seal each message as its own chunk, emit it immediately, and end the stream with a final
 * empty chunk carrying the final flag. Same frame layout, same nonce scheme, same key — an
 * `openStream` that can read a `.tappbak` reads this without knowing the difference, which is
 * what keeps ADR-03 §Revisit's "one container" promise true. What it costs is a tag per
 * message instead of per 64 KiB, which on a 1 000-entry sync is a few kilobytes.
 */
export declare function sealMessages(key: Uint8Array, nonceBase: Uint8Array, associatedData: Uint8Array, messages: AsyncIterable<Message>): AsyncIterable<Uint8Array>;
/**
 * Opens sealed frames and yields the messages inside them.
 *
 * Yields as it goes and throws at the end if the stream stopped early, in that order. See the
 * note at the top of this file: the caller keeps what it has applied.
 */
export declare function openMessages(key: Uint8Array, nonceBase: Uint8Array, associatedData: Uint8Array, frames: AsyncIterable<Uint8Array>): AsyncIterable<Message>;
export {};
