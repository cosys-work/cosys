/**
 * **`BlobStore`: where the bytes of an attachment are kept, by key** (founder, 2026-10-30;
 * ADR-15 §5 as amended; PLAN M26-2).
 *
 * One interface, three implementations: the phone's file store (`apps/tapp/src/data/attachments`),
 * the clinic archive's Garage store (PLAN M26-5), and `createMemoryBlobStores` here for tests.
 * Every one passes `BLOB_STORE_CONFORMANCE`, so a caller written against one is written against
 * all three. What the interface promises:
 *
 * - **The digest is checked before anything is kept.** `put` hashes the bytes as they stream
 *   and stores them only when they hash to the digest the caller named; otherwise nothing is
 *   kept under the key and `put` rejects with `BlobError('digest')`. A stream that fails part way
 *   leaves nothing either.
 * - **Write-once.** A key holds one set of bytes for its life. Putting the same bytes again is a
 *   success that changes nothing (re-delivery is part of the protocol); different bytes under a
 *   held key are refused with `BlobError('exists')`, and what was held stays.
 * - **One store per account.** A store is opened for one account (a phone account, a clinic's
 *   patient namespace), and nothing it does reaches another's. There is no deduplication across
 *   them: ADR-15 §5 rejects it, because a shared object is one patient's bytes reachable from
 *   another's erasure.
 * - **Erasure is a prefix delete.** `deletePrefix` removes every key that starts with a
 *   non-empty prefix and says how many went; for the archive the prefix is the patient's, and the
 *   content key's destruction follows it (ADR-17 §5a).
 *
 * Nothing here holds a whole file (ADR-03 rule 7): bytes go in and come out as chunks.
 *
 * @module
 */
/** Why a store refused: a bad key, bytes that did not match, a key already holding others, or none. */
export type BlobErrorCode = 'key' | 'digest' | 'exists' | 'missing';
export declare class BlobError extends Error {
    readonly code: BlobErrorCode;
    constructor(code: BlobErrorCode, message: string);
}
/** What a `put` did. */
export interface BlobPut {
    /** The size of the bytes, whether or not they were written now. */
    readonly bytes: number;
    /** False when the key already held these bytes and nothing was written. */
    readonly stored: boolean;
}
export interface BlobStore {
    /**
     * Keeps `chunks` under `key` if they hash to `sha256` (lowercase hex). See the module note.
     * `bytes` is the size, when the caller knows it: an object store that must declare a length
     * before the first byte (S3's `Content-Length`, the archive's Garage store, PLAN M26-5) needs
     * it and refuses a put without it; the others ignore it.
     */
    put(key: string, sha256: string, chunks: AsyncIterable<Uint8Array>, options?: {
        readonly bytes?: number;
    }): Promise<BlobPut>;
    /** The bytes under `key`, in chunks. Iterating a key not held throws `BlobError('missing')`. */
    get(key: string): AsyncIterable<Uint8Array>;
    /** Whether `key` holds bytes. */
    has(key: string): Promise<boolean>;
    /** Removes `key`. Removing a key not held is not an error. */
    delete(key: string): Promise<void>;
    /** Removes every key starting with `prefix`, which may not be empty. Returns how many. */
    deletePrefix(prefix: string): Promise<number>;
}
/**
 * Whether `key` is one every store accepts: segments of letters, digits, `_`, `.` and `-`,
 * separated by `/`, none of them `.` or `..`, 512 characters at most. An implementation may
 * narrow it (the phone's keys are bare file names) and says so.
 */
export declare function isBlobKey(key: string): boolean;
/** Throws `BlobError('key')` unless `key` is one `isBlobKey` accepts. */
export declare function assertBlobKey(key: string): void;
/** Throws `BlobError('key')` unless `sha256` is lowercase hex of the right length. */
export declare function assertDigest(sha256: string): void;
/** Throws `BlobError('key')` unless `prefix` is a non-empty start of a key. */
export declare function assertBlobPrefix(prefix: string): void;
/**
 * Passes `chunks` through while hashing them. `done()` after the last chunk gives the digest
 * and the size; it throws if read before the stream ended.
 */
export declare function hashing(chunks: AsyncIterable<Uint8Array>): {
    readonly chunks: AsyncIterable<Uint8Array>;
    done(): {
        readonly sha256: string;
        readonly bytes: number;
    };
};
/** The digest and size of a stream, read to its end. */
export declare function digestOf(chunks: AsyncIterable<Uint8Array>): Promise<{
    readonly sha256: string;
    readonly bytes: number;
}>;
/**
 * In-memory stores, one per account over one shared map, for tests and the conformance suite.
 * Holding whole files is what makes it a test double and nothing else.
 */
export declare function createMemoryBlobStores(): (account: string) => BlobStore;
/**
 * What the suite needs from an implementation: a store for an account, the same backing each
 * time for the same account, and optionally every stored name it holds for that account, partial
 * files included, so the suite can see that a failed `put` left nothing behind.
 */
export interface BlobStoreHarness {
    open(account: string): Promise<BlobStore> | BlobStore;
    residue?(account: string): Promise<readonly string[]>;
}
/** One case of the suite: plain functions, so the package needs no test runner to export them. */
export interface BlobConformanceCase {
    readonly name: string;
    run(harness: BlobStoreHarness): Promise<void>;
}
export declare const BLOB_STORE_CONFORMANCE: readonly BlobConformanceCase[];
