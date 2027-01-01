/**
 * Images, audio and other files. A file is cut into pieces, and each is encrypted and kept under the hash
 * of its encrypted bytes, beside the log. What finds and opens them, the list of pieces and the file's
 * key, goes into a record's body. So a file is shared with its record, and redacting the record in a
 * `SealedLog` makes the file unreadable wherever the redaction arrives. In a plain `Log` the key is open
 * to whoever has the log.
 *
 * @module
 */

import { bytesToHex, NONCE_BYTES, open, randomKey, seal, sha256Bytes } from '@cosys/crypto';
import { fromBase64, toBase64 } from '@cosys/crypto/base64';
import { PenError } from '@cosys/meta';

import type { Engine } from '../kernel/engine.ts';
import type { Remote } from '../kernel/remote.ts';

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
export const PIECE = 1 << 20;
/** The last piece is filled up to a multiple of this, so that its length says less. */
const FILL = 4096;

const encoder = new TextEncoder();
const ABOUT = encoder.encode('penlog-piece/1');

/** A file has a key of its own and seals each place in it once, so the place serves as the nonce. */
const nonceOf = (at: number): Uint8Array => {
  const nonce = new Uint8Array(NONCE_BYTES);
  new DataView(nonce.buffer).setUint32(0, at);
  return nonce;
};
const nameOf = (bytes: Uint8Array): string => bytesToHex(sha256Bytes(bytes));

/** Pieces in the store a log is in, or in another. An engine only adds, so a piece kept here stays. */
export const enginePieces = (engine: Engine): Pieces => {
  const get = async (name: string): Promise<Uint8Array | null> =>
    (await engine.read([`b/${name}`]))[0] ?? null;
  return {
    nameOf: (piece) => piece,
    get,
    put: async (piece, bytes) => {
      if (await get(piece)) return;
      await engine.write([[`b/${piece}`, bytes]]).catch(async (e: unknown) => {
        // Only these bytes have this name, so whoever was first wrote the same.
        if (!(e instanceof PenError && (await get(piece)))) throw e;
      });
    },
  };
};

/** The bytes of a file: all at once, or in runs of any length, so that a large one need not fit in memory. */
export type Source = Uint8Array | Iterable<Uint8Array> | AsyncIterable<Uint8Array>;

/** The bytes again, in runs of one piece's length, and a shorter one at the end. */
async function* cut(source: Source): AsyncGenerator<Uint8Array> {
  let piece = new Uint8Array(PIECE);
  let filled = 0;
  for await (const some of source instanceof Uint8Array ? [source] : source)
    for (let at = 0; at < some.length;) {
      const run = some.subarray(at, at + PIECE - filled);
      piece.set(run, filled);
      filled += run.length;
      at += run.length;
      if (filled < PIECE) continue;
      yield piece;
      piece = new Uint8Array(PIECE);
      filled = 0;
    }
  if (filled > 0) yield piece.subarray(0, filled);
}

/** Keeps a file's pieces. Append a record with the answer in its body once this has returned. */
export async function putFile(to: Pieces, source: Source, type: string): Promise<FileRef> {
  const key = randomKey();
  const pieces: string[] = [];
  let size = 0;
  for await (const run of cut(source)) {
    size += run.length;
    const full = new Uint8Array(Math.ceil(run.length / FILL) * FILL);
    full.set(run);
    const sealed = seal(key, nonceOf(pieces.length), full, ABOUT);
    const name = nameOf(sealed);
    await to.put(name, sealed);
    pieces.push(name);
  }
  return { type, size, fileKey: toBase64(key), pieces };
}

/** A piece that no place given has, or has whole. Another place, or a later try, may. */
export class MissingPiece extends Error {
  constructor(readonly piece: string) {
    super(`piece ${piece} is not here`);
  }
}

/** A piece from the first place that has it whole, and which place that was. */
async function find(
  from: readonly Pieces[],
  piece: string,
): Promise<{ bytes: Uint8Array; place: number }> {
  let fault: unknown;
  for (const [place, p] of from.entries()) {
    try {
      const bytes = await p.get(p.nameOf(piece));
      if (bytes && nameOf(bytes) === piece) return { bytes, place };
    } catch (e) {
      // It may be out of reach, and the next one not.
      fault = e;
    }
  }
  throw fault ?? new MissingPiece(piece);
}

/**
 * A file's bytes, or those from `start` up to but not including `end`, a piece at a time. Places are
 * tried in order, so give the device's own first. What comes from a later one is then kept in the first
 * when `keep` is set.
 */
export async function* readFile(
  from: Pieces | readonly Pieces[],
  file: FileRef,
  part: { readonly start?: number; readonly end?: number; readonly keep?: boolean } = {},
): AsyncGenerator<Uint8Array> {
  const places = Array.isArray(from) ? (from as readonly Pieces[]) : [from as Pieces];
  if (!isFile(file)) throw new Error('this is not a file that putFile gave');
  const start = Math.max(0, part.start ?? 0);
  const end = Math.min(file.size, part.end ?? file.size);
  const key = fromBase64(file.fileKey);
  for (let at = Math.floor(start / PIECE); at * PIECE < end; at++) {
    const name = file.pieces[at] as string;
    const { bytes, place } = await find(places, name);
    if (part.keep && place > 0) await places[0]?.put(name, bytes);
    const base = at * PIECE;
    const opened = open(key, nonceOf(at), bytes, ABOUT);
    const last = Math.min(PIECE, end - base);
    if (opened.length < last) throw new Error('the file is shorter than its record says');
    yield opened.subarray(Math.max(0, start - base), last);
  }
}

/** All of a file at once, or a part of it. */
export async function fileBytes(...given: Parameters<typeof readFile>): Promise<Uint8Array> {
  const runs: Uint8Array[] = [];
  for await (const run of readFile(...given)) runs.push(run);
  const out = new Uint8Array(runs.reduce((n, r) => n + r.length, 0));
  let at = 0;
  for (const run of runs) {
    out.set(run, at);
    at += run.length;
  }
  return out;
}

/** Copies the pieces that `to` lacks, still encrypted. Safe to repeat, and to stop halfway. */
export async function sendFile(
  from: Pieces,
  to: Pieces,
  file: Pick<FileRef, 'pieces'>,
): Promise<{ readonly sent: number }> {
  let sent = 0;
  for (const piece of new Set(file.pieces)) {
    if (await to.get(to.nameOf(piece))) continue;
    await to.put(piece, (await find([from], piece)).bytes);
    sent++;
  }
  return { sent };
}

const isObj = (x: unknown): x is Readonly<Record<string, unknown>> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

/** A body without its files' keys, for a reader that may know of a file and not open it. */
export function withoutFileKeys(body: unknown): unknown {
  if (Array.isArray(body)) return body.map(withoutFileKeys);
  if (!isObj(body)) return body;
  const { fileKey: _, ...file } = body;
  return Object.fromEntries(
    Object.entries(isFile(body) ? file : body).map(([k, v]) => [k, withoutFileKeys(v)]),
  );
}

/**
 * Whether a value in a body names a file kept by `putFile`. It looks at the form alone, and not at whether
 * the pieces are held.
 */
export function isFile(x: unknown): x is FileRef {
  if (!isObj(x)) return false;
  const { type, size, fileKey, pieces } = x;
  return (
    typeof type === 'string' &&
    typeof fileKey === 'string' &&
    Number.isSafeInteger(size) &&
    (size as number) >= 0 &&
    Array.isArray(pieces) &&
    pieces.length === Math.ceil((size as number) / PIECE) &&
    pieces.every((p) => typeof p === 'string' && /^[0-9a-f]{64}$/.test(p))
  );
}

/** Every file that a body names, however deep. */
export function filesIn(body: unknown): FileRef[] {
  if (isFile(body)) return [body];
  if (Array.isArray(body)) return body.flatMap(filesIn);
  return isObj(body) ? Object.values(body).flatMap(filesIn) : [];
}
