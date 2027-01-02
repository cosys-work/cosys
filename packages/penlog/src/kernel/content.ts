/**
 * What is sealed of a record: its entity and its body, as bytes. A body is JSON for whoever
 * writes and reads it. In here its long lists of numbers are bytes, since as text a vector takes several times
 * the room, and most of the time to open it goes on reading digits.
 *
 *     [ [ [path, kind, bytes] ... ], entity, JSON ] and zeros up to a multiple of 64 bytes
 *
 * It is deterministic CBOR. A list that was taken out leaves `null` in the JSON, at its path: a text for the
 * key of an object, and a number for a place in a list. JSON does not end in a zero, so the padding is told
 * from the content.
 *
 * @module
 */

import { CBOR, type CborArray, type CborObject } from '@cosys/cbor';
import { PenError } from '@cosys/meta';
import { canonicalJson } from '@cosys/prismql';

import { CELLS, type CellKind, type Cells } from './tile.ts';

/** Lengths are rounded up to this many bytes, so that they say less about the content. */
const BLOCK = 64;
/** A shorter list stays in the JSON, where it takes about as little. */
const LEAST = 16;

const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

type Path = readonly (string | number)[];

/** The narrowest kind that holds every number exactly, or `null` for a list that has something else in it. */
export function kindOf(xs: readonly unknown[]): CellKind | null {
  let [low, high, whole, single] = [0, 0, true, true];
  for (const x of xs) {
    if (typeof x !== 'number') return null;
    if (x < low) low = x;
    if (x > high) high = x;
    whole &&= Number.isInteger(x);
    single &&= Math.fround(x) === x;
  }
  if (whole && low >= 0 && high <= 0xff) return 'u8';
  if (whole && low >= -0x8000 && high <= 0x7fff) return 'i16';
  if (whole && low >= -0x80000000 && high <= 0x7fffffff) return 'i32';
  return single ? 'f32' : 'f64';
}

/** The value without its long lists of numbers, which go to `out`. */
function without(x: unknown, path: Path, out: [Path, CellKind, Cells][]): unknown {
  if (Array.isArray(x)) {
    const kind = x.length >= LEAST ? kindOf(x) : null;
    if (kind === null) return x.map((y, i) => without(y, [...path, i], out));
    out.push([path, kind, CELLS[kind].from(x as number[])]);
    return null;
  }
  if (!isObj(x)) return x;
  return Object.fromEntries(
    Object.entries(x).map(([k, v]) => [
      k,
      typeof v === 'object' ? without(v, [...path, k], out) : v,
    ]),
  );
}

/** The bytes to seal. The body is one that a tile holds: finite numbers, and keys in order. */
export function contentBytes(entity: string, body: unknown): Uint8Array {
  const taken: [Path, CellKind, Cells][] = [];
  const rest = canonicalJson(without(body, [], taken));
  const lists = CBOR.Array();
  for (const [path, kind, { buffer, byteOffset, byteLength }] of taken) {
    const steps = CBOR.Array();
    for (const s of path) steps.add(typeof s === 'string' ? CBOR.String(s) : CBOR.Int(s));
    lists.add(
      CBOR.Array()
        .add(steps)
        .add(CBOR.String(kind))
        .add(CBOR.Bytes(new Uint8Array(buffer, byteOffset, byteLength))),
    );
  }
  const plain = CBOR.Array().add(lists).add(CBOR.String(entity)).add(CBOR.String(rest)).encode();
  const out = new Uint8Array(Math.ceil(plain.length / BLOCK) * BLOCK);
  out.set(plain);
  return out;
}

const isText = (x: CborObject): boolean => x instanceof CBOR.String;

const NOT_CONTENT = 'what was sealed is not the content of a record';

function put(root: { body: unknown }, item: CborObject): void {
  const [path, kind, data, ...more] = (item as CborArray).toArray();
  if (!path || !kind || !data || more.length > 0) throw new PenError(NOT_CONTENT);
  const steps = (path as CborArray)
    .toArray()
    .map((s) => (isText(s) ? s.getString() : s.getUint32()));
  let at: unknown = root;
  let next: string | number = 'body';
  for (const step of steps) {
    at = (at as Record<string | number, unknown>)[next];
    // A key for an object and a place for a list, and only what is there.
    if (typeof at !== 'object' || at === null || (typeof step === 'number') !== Array.isArray(at))
      throw new PenError(NOT_CONTENT);
    if (!Object.hasOwn(at, step)) throw new PenError(NOT_CONTENT);
    next = step;
  }
  const holder = at as Record<string | number, unknown>;
  const name = kind.getString();
  if (holder[next] !== null || !Object.hasOwn(CELLS, name)) throw new PenError(NOT_CONTENT);
  const make = CELLS[name as CellKind];
  const bytes = data.getBytes();
  if (bytes.length % make.BYTES_PER_ELEMENT !== 0) throw new PenError(NOT_CONTENT);
  holder[next] = Array.from<number>(new make(bytes.slice().buffer));
}

/** What was sealed, or a `PenError` when it is not in this form. */
export function readContent(bytes: Uint8Array): { entity: string; body: unknown } {
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  try {
    const [lists, entity, rest, ...more] = (
      CBOR.decode(bytes.subarray(0, end)) as CborArray
    ).toArray();
    if (!lists || !entity || !rest || more.length > 0) throw new PenError(NOT_CONTENT);
    const root = { body: JSON.parse(rest.getString()) as unknown };
    for (const item of (lists as CborArray).toArray()) put(root, item);
    return { entity: entity.getString(), body: root.body };
  } catch {
    // Whatever failed, whoever sealed this sealed something else.
    throw new PenError(NOT_CONTENT);
  }
}
