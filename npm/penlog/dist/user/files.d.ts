/**
 * Images, audio and other files. A file is cut into pieces, and each is encrypted and kept under the hash
 * of its encrypted bytes, beside the log. What finds and opens them, the list of pieces and the file's
 * key, goes into a record's body. So a file is shared with its record, and redacting the record in a
 * `SealedLog` makes the file unreadable wherever the redaction arrives. In a plain `Log` the key is open
 * to whoever has the log.
 *
 * @module
 */
import type { Engine } from '../kernel/engine.js';
import type { Remote } from '../kernel/remote.js';
/** What a record's body says of a file. Keep it anywhere in the body. */
export type FileRef = {
    /** The media type, such as `image/png`. */
    readonly type: string;
    /** Bytes. */
    readonly size: number;
    readonly fileKey: string;
    readonly pieces: readonly string[];
};
/**
 * Where pieces are kept. A `Remote` is one, given a database or a prefix of its own: among tiles, a pull
 * would take a piece for a tile and refuse it.
 */
export type Pieces = Pick<Remote, 'nameOf' | 'get' | 'put'>;
/** Bytes in a piece. A part of a file is read without the pieces around it. */
export declare const PIECE: number;
/** Pieces in the store a log is in, or in another. An engine only adds, so a piece kept here stays. */
export declare const enginePieces: (engine: Engine) => Pieces;
/** The bytes of a file: all at once, or in runs of any length, so that a large one need not fit in memory. */
export type Source = Uint8Array | Iterable<Uint8Array> | AsyncIterable<Uint8Array>;
/** Keeps a file's pieces. Append a record with the answer in its body once this has returned. */
export declare function putFile(to: Pieces, source: Source, type: string): Promise<FileRef>;
/** A piece that no place given has, or has whole. Another place, or a later try, may. */
export declare class MissingPiece extends Error {
    readonly piece: string;
    constructor(piece: string);
}
/**
 * A file's bytes, or those from `start` up to but not including `end`, a piece at a time. Places are
 * tried in order, so give the device's own first. What comes from a later one is then kept in the first
 * when `keep` is set.
 */
export declare function readFile(from: Pieces | readonly Pieces[], file: FileRef, part?: {
    readonly start?: number;
    readonly end?: number;
    readonly keep?: boolean;
}): AsyncGenerator<Uint8Array>;
/** All of a file at once, or a part of it. */
export declare function fileBytes(...given: Parameters<typeof readFile>): Promise<Uint8Array>;
/** Copies the pieces that `to` lacks, still encrypted. Safe to repeat, and to stop halfway. */
export declare function sendFile(from: Pieces, to: Pieces, file: Pick<FileRef, 'pieces'>): Promise<{
    readonly sent: number;
}>;
/** A body without its files' keys, for a reader that may know of a file and not open it. */
export declare function withoutFileKeys(body: unknown): unknown;
/**
 * Whether a value in a body names a file kept by `putFile`. It looks at the form alone, and not at whether
 * the pieces are held.
 */
export declare function isFile(x: unknown): x is FileRef;
/** Every file that a body names, however deep. */
export declare function filesIn(body: unknown): FileRef[];
