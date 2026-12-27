/**
 * Byte-stream plumbing for the `.tappbak` container (ADR-03 §7).
 *
 * The container is written and read as a stream because "export and restore must never
 * hold a whole attachment, let alone a whole archive, in memory" — a 4 GB phone holding a
 * 5 MB photo twice, plus a tar writer and a cipher, is the failure that rule exists to
 * prevent. Streams arrive in whatever sizes the file system feels like, and both the tar
 * format and the chunked cipher need *exact* lengths: 512-byte headers, fixed-size
 * plaintext chunks, a 4-byte frame length. These two helpers are that mismatch, solved
 * once.
 *
 * Nothing here is crypto and nothing here is app-specific; it is `Uint8Array` arithmetic.
 *
 * @module
 */
/** Concatenates chunks into one buffer. Callers use it for small, bounded things only. */
export declare function concatBytes(chunks: readonly Uint8Array[]): Uint8Array;
/**
 * Re-chunks a stream to exactly `size` bytes per piece, with a shorter final piece.
 *
 * An empty input yields nothing at all rather than one empty chunk — a caller that needs
 * to know it saw the end uses the return of `next()`, not a zero-length buffer.
 */
export declare function rechunk(source: AsyncIterable<Uint8Array>, size: number): AsyncIterable<Uint8Array>;
/**
 * Pull-style reader over a byte stream: "give me exactly N bytes".
 *
 * The tar reader and the cipher's frame reader are both written against this rather than
 * against an iterator, because both are parsers — a parser that has to remember how much
 * of a header it has seen so far is where an off-by-one becomes a corrupt restore.
 */
export interface ByteReader {
    /**
     * Exactly `length` bytes, or null at a clean end of stream. Throws when the stream ends
     * part-way through — a truncated archive is a fault, not an outcome.
     */
    exact(length: number): Promise<Uint8Array | null>;
    /** Up to `length` bytes; shorter at the end. Null once nothing is left. */
    some(length: number): Promise<Uint8Array | null>;
    /** True when the stream has no bytes left. */
    done(): Promise<boolean>;
    /**
     * Everything not yet read, as a stream of its own.
     *
     * The `.tappbak` container is a plaintext header followed by ciphertext, and the header
     * has to be parsed before the key that opens the rest can even be derived. Handing the
     * remainder on as a stream is what keeps that a single pass over the file — the
     * alternative is reading the file twice, or holding it.
     *
     * The reader is spent once this is called.
     */
    rest(): AsyncIterable<Uint8Array>;
}
/** Thrown by {@link ByteReader.exact} when the stream ends part-way through the bytes asked for. */
export declare class TruncatedStreamError extends Error {
    readonly wanted: number;
    readonly got: number;
    /**
     * Records how many bytes were asked for and how many arrived.
     *
     * @param wanted The number of bytes the caller asked for.
     * @param got The number of bytes left in the stream when it ended.
     */
    constructor(wanted: number, got: number);
}
/**
 * Wraps a byte stream in a {@link ByteReader}. The source is pulled lazily, only as far as
 * each read needs, and is consumed: nothing else should iterate it afterwards.
 */
export declare function createByteReader(source: AsyncIterable<Uint8Array>): ByteReader;
/** Big-endian unsigned 32-bit, the only integer encoding the container uses. */
export declare function writeUint32(value: number): Uint8Array;
/**
 * Reads a big-endian unsigned 32-bit integer at `offset` (default 0). Throws `RangeError`
 * when fewer than four bytes are available there.
 */
export declare function readUint32(bytes: Uint8Array, offset?: number): number;
/** Encodes a string as UTF-8 bytes. */
export declare function utf8(text: string): Uint8Array;
/** Decodes UTF-8 bytes to a string. Invalid sequences become U+FFFD rather than throwing. */
export declare function fromUtf8(bytes: Uint8Array): string;
