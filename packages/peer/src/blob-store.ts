import { bytesToHex, createSha256Stream } from './deps.ts';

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

export class BlobError extends Error {
  readonly code: BlobErrorCode;
  constructor(code: BlobErrorCode, message: string) {
    super(message);
    this.name = 'BlobError';
    this.code = code;
  }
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
  put(
    key: string,
    sha256: string,
    chunks: AsyncIterable<Uint8Array>,
    options?: { readonly bytes?: number },
  ): Promise<BlobPut>;
  /** The bytes under `key`, in chunks. Iterating a key not held throws `BlobError('missing')`. */
  get(key: string): AsyncIterable<Uint8Array>;
  /** Whether `key` holds bytes. */
  has(key: string): Promise<boolean>;
  /** Removes `key`. Removing a key not held is not an error. */
  delete(key: string): Promise<void>;
  /** Removes every key starting with `prefix`, which may not be empty. Returns how many. */
  deletePrefix(prefix: string): Promise<number>;
}

const SEGMENT = /^[0-9A-Za-z_.-]{1,128}$/;
const HEX64 = /^[0-9a-f]{64}$/;

/**
 * Whether `key` is one every store accepts: segments of letters, digits, `_`, `.` and `-`,
 * separated by `/`, none of them `.` or `..`, 512 characters at most. An implementation may
 * narrow it (the phone's keys are bare file names) and says so.
 */
export function isBlobKey(key: string): boolean {
  if (key.length === 0 || key.length > 512) return false;
  return key
    .split('/')
    .every((segment) => SEGMENT.test(segment) && segment !== '.' && segment !== '..');
}

/** Throws `BlobError('key')` unless `key` is one `isBlobKey` accepts. */
export function assertBlobKey(key: string): void {
  if (!isBlobKey(key)) throw new BlobError('key', 'that is not a key a blob store takes');
}

/** Throws `BlobError('key')` unless `sha256` is lowercase hex of the right length. */
export function assertDigest(sha256: string): void {
  if (!HEX64.test(sha256)) throw new BlobError('key', 'a digest is 64 lowercase hex characters');
}

/** Throws `BlobError('key')` unless `prefix` is a non-empty start of a key. */
export function assertBlobPrefix(prefix: string): void {
  if (prefix.length === 0 || !isBlobKey(prefix.replace(/\/$/, '')))
    throw new BlobError('key', 'a prefix is a non-empty start of a key');
}

/**
 * Passes `chunks` through while hashing them. `done()` after the last chunk gives the digest
 * and the size; it throws if read before the stream ended.
 */
export function hashing(chunks: AsyncIterable<Uint8Array>): {
  readonly chunks: AsyncIterable<Uint8Array>;
  done(): { readonly sha256: string; readonly bytes: number };
} {
  const hash = createSha256Stream();
  let bytes = 0;
  let result: { sha256: string; bytes: number } | null = null;
  return {
    chunks: (async function* () {
      for await (const chunk of chunks) {
        hash.update(chunk);
        bytes += chunk.length;
        yield chunk;
      }
      result = { sha256: hash.hex(), bytes };
    })(),
    done() {
      if (result === null) throw new Error('the stream has not ended');
      return result;
    },
  };
}

/** The digest and size of a stream, read to its end. */
export async function digestOf(
  chunks: AsyncIterable<Uint8Array>,
): Promise<{ readonly sha256: string; readonly bytes: number }> {
  const hashed = hashing(chunks);
  for await (const chunk of hashed.chunks) void chunk;
  return hashed.done();
}

/**
 * In-memory stores, one per account over one shared map, for tests and the conformance suite.
 * Holding whole files is what makes it a test double and nothing else.
 */
export function createMemoryBlobStores(): (account: string) => BlobStore {
  const accounts = new Map<string, Map<string, { sha256: string; bytes: Uint8Array }>>();
  return (account) => {
    const held = accounts.get(account) ?? new Map<string, { sha256: string; bytes: Uint8Array }>();
    accounts.set(account, held);
    return {
      async put(key, sha256, chunks) {
        assertBlobKey(key);
        assertDigest(sha256);
        const parts: Uint8Array[] = [];
        const hashed = hashing(chunks);
        for await (const chunk of hashed.chunks) parts.push(chunk.slice());
        const got = hashed.done();
        if (got.sha256 !== sha256)
          throw new BlobError('digest', 'the bytes do not hash to the digest they were sent under');
        const existing = held.get(key);
        if (existing !== undefined) {
          if (existing.sha256 === sha256) return { bytes: existing.bytes.length, stored: false };
          throw new BlobError('exists', 'that key already holds other bytes');
        }
        const bytes = new Uint8Array(got.bytes);
        let offset = 0;
        for (const part of parts) {
          bytes.set(part, offset);
          offset += part.length;
        }
        held.set(key, { sha256, bytes });
        return { bytes: bytes.length, stored: true };
      },
      get(key) {
        return (async function* () {
          assertBlobKey(key);
          const found = held.get(key);
          if (found === undefined) throw new BlobError('missing', 'nothing is held under that key');
          for (let offset = 0; offset < found.bytes.length; offset += 64 * 1024)
            yield found.bytes.slice(offset, offset + 64 * 1024);
        })();
      },
      async has(key) {
        assertBlobKey(key);
        return held.has(key);
      },
      async delete(key) {
        assertBlobKey(key);
        held.delete(key);
      },
      async deletePrefix(prefix) {
        assertBlobPrefix(prefix);
        let removed = 0;
        for (const key of [...held.keys()]) {
          if (!key.startsWith(prefix)) continue;
          held.delete(key);
          removed += 1;
        }
        return removed;
      },
    };
  };
}

// ── The conformance suite ─────────────────────────────────────────────────────────────────────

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

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(`blob store conformance: ${message}`);
}

async function* chunked(bytes: Uint8Array, size = 1000): AsyncIterable<Uint8Array> {
  for (let offset = 0; offset < bytes.length; offset += size) yield bytes.slice(offset, offset + size);
}

async function collect(chunks: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const chunk of chunks) parts.push(chunk);
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function rejectsWith(promise: Promise<unknown>, code: BlobErrorCode): Promise<boolean> {
  try {
    await promise;
    return false;
  } catch (error) {
    // By name and code, not class, so a store written elsewhere (the archive's Garage store is
    // plain JavaScript beside the service) passes the same suite with its own error type.
    const named = error as { name?: unknown; code?: unknown } | null;
    return named?.name === 'BlobError' && named.code === code;
  }
}

/** Bytes that differ by seed, a few chunks long. */
function fileOf(seed: number, length = 4500): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) bytes[i] = (seed * 31 + i * 7) & 0xff;
  return bytes;
}

async function digestHex(bytes: Uint8Array): Promise<string> {
  return (await digestOf(chunked(bytes))).sha256;
}

/**
 * Keys the suite uses. Bare names with one extension, so they suit the narrowest store (the
 * phone's file names) and every wider one.
 */
const KEY = (group: string, n: number) => `pat-${group}-${String(n).padStart(4, '0')}.bin`;

export const BLOB_STORE_CONFORMANCE: readonly BlobConformanceCase[] = [
  {
    name: 'keeps bytes under a key and gives them back in order',
    async run(harness) {
      const store = await harness.open('acct-1');
      const file = fileOf(1);
      const put = await store.put(KEY('a', 1), await digestHex(file), chunked(file), { bytes: file.length });
      check(put.stored && put.bytes === file.length, 'a new key is stored, with its size');
      check(await store.has(KEY('a', 1)), 'has() sees what put() kept');
      const back = await collect(store.get(KEY('a', 1)));
      check(bytesToHex(back) === bytesToHex(file), 'get() returns the bytes put() was given');
    },
  },
  {
    name: 'refuses bytes that do not match their digest, and keeps nothing',
    async run(harness) {
      const store = await harness.open('acct-1');
      const wrong = await digestHex(fileOf(9));
      check(await rejectsWith(store.put(KEY('a', 2), wrong, chunked(fileOf(2)), { bytes: 4500 }), 'digest'), 'a mismatch is a digest error');
      check(!(await store.has(KEY('a', 2))), 'nothing is held after a mismatch');
      check(await rejectsWith(collect(store.get(KEY('a', 2))), 'missing'), 'get() of it is missing');
      check((await harness.residue?.('acct-1'))?.every((name) => name !== KEY('a', 2)) ?? true, 'no file is left under the key');
    },
  },
  {
    name: 'is write-once: the same bytes again change nothing, other bytes are refused',
    async run(harness) {
      const store = await harness.open('acct-1');
      const file = fileOf(3);
      const digest = await digestHex(file);
      await store.put(KEY('a', 3), digest, chunked(file), { bytes: file.length });
      const again = await store.put(KEY('a', 3), digest, chunked(file, 700), { bytes: file.length });
      check(!again.stored && again.bytes === file.length, 'a re-delivery stores nothing');
      const other = fileOf(4);
      check(
        await rejectsWith(store.put(KEY('a', 3), await digestHex(other), chunked(other), { bytes: other.length }), 'exists'),
        'other bytes under a held key are refused',
      );
      check(bytesToHex(await collect(store.get(KEY('a', 3)))) === bytesToHex(file), 'what was held stays');
    },
  },
  {
    name: 'keeps one account’s keys from another’s',
    async run(harness) {
      const one = await harness.open('acct-1');
      const two = await harness.open('acct-2');
      const file = fileOf(5);
      await one.put(KEY('b', 1), await digestHex(file), chunked(file), { bytes: file.length });
      check(!(await two.has(KEY('b', 1))), 'another account does not see it');
      check(await rejectsWith(collect(two.get(KEY('b', 1))), 'missing'), 'nor read it');
      const theirs = fileOf(6);
      await two.put(KEY('b', 1), await digestHex(theirs), chunked(theirs), { bytes: theirs.length });
      check(bytesToHex(await collect(one.get(KEY('b', 1)))) === bytesToHex(file), 'the same key in two accounts is two files');
      check((await two.deletePrefix('pat-b-')) === 1, 'a prefix delete counts its own account only');
      check(await one.has(KEY('b', 1)), 'and leaves the other account alone');
    },
  },
  {
    name: 'deletes by prefix, and only by a prefix that names something',
    async run(harness) {
      const store = await harness.open('acct-3');
      for (const [group, n] of [['c', 1], ['c', 2], ['d', 1]] as const) {
        const file = fileOf(n + group.charCodeAt(0));
        await store.put(KEY(group, n), await digestHex(file), chunked(file), { bytes: file.length });
      }
      check((await store.deletePrefix('pat-c-')) === 2, 'both keys under the prefix go');
      check(!(await store.has(KEY('c', 1))) && !(await store.has(KEY('c', 2))), 'and are gone');
      check(await store.has(KEY('d', 1)), 'a key outside the prefix stays');
      check(await rejectsWith(store.deletePrefix(''), 'key'), 'an empty prefix is refused');
      check((await store.deletePrefix('pat-c-')) === 0, 'deleting again finds nothing');
    },
  },
  {
    name: 'deletes one key, and deleting it again is not an error',
    async run(harness) {
      const store = await harness.open('acct-4');
      const file = fileOf(7);
      await store.put(KEY('e', 1), await digestHex(file), chunked(file), { bytes: file.length });
      await store.delete(KEY('e', 1));
      check(!(await store.has(KEY('e', 1))), 'a deleted key is gone');
      await store.delete(KEY('e', 1));
    },
  },
  {
    name: 'refuses a key that could leave the store',
    async run(harness) {
      const store = await harness.open('acct-4');
      const file = fileOf(8);
      const digest = await digestHex(file);
      for (const key of ['', '../escape.bin', '/rooted.bin', 'a//b.bin', 'sp ace.bin'])
        check(await rejectsWith(store.put(key, digest, chunked(file), { bytes: file.length }), 'key'), `\`${key}\` is refused`);
    },
  },
  {
    name: 'keeps nothing when the stream fails part way',
    async run(harness) {
      const store = await harness.open('acct-5');
      const file = fileOf(10, 9000);
      const digest = await digestHex(file);
      async function* dies(): AsyncIterable<Uint8Array> {
        yield file.slice(0, 3000);
        throw new Error('the session ended');
      }
      let failed = false;
      try {
        await store.put(KEY('f', 1), digest, dies(), { bytes: file.length });
      } catch {
        failed = true;
      }
      check(failed, 'put() rejects when its stream does');
      check(!(await store.has(KEY('f', 1))), 'nothing is held under the key');
      check(((await harness.residue?.('acct-5')) ?? []).length === 0, 'and no partial file is left anywhere');
    },
  },
];
