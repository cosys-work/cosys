/**
 * A tile: some records of one concept, laid out by column, in bytes that never change and that
 * are named by their SHA-256.
 *
 * A table is an array along one dimension, its key, so a table's tiles are runs of its rows. A
 * concept's *shape* says which fields of the body get a packed column of their own: whole numbers,
 * numbers, text, booleans, bytes that JSON writes as base64 or hex, and fixed-size blocks of cells for a
 * vector or a piece of a larger array.
 * A shape is a hint about layout. A value that does not fit its column stays in the rest of the body, so
 * decoding always gives back the record that was appended, and two devices may use different shapes.
 *
 * @module
 */

import { CBOR, type CborArray, type CborObject } from '@cosys/cbor';
import { bytesToHex, hexToBytes, sha256Bytes } from '@cosys/crypto';
import { fromBase64, toBase64 } from '@cosys/crypto/base64';
import { canonical, type Rec, type Relation } from '@cosys/meta';
import { canonicalJson } from '@cosys/prismql';

/** Kinds of numbers in packed cells, the least byte first as on every device this runs on. */
export const CELLS = {
  f32: Float32Array,
  f64: Float64Array,
  i32: Int32Array,
  i16: Int16Array,
  u8: Uint8Array,
} as const;
/** The name of a kind of number in packed cells, such as `f32`. */
export type CellKind = keyof typeof CELLS;
/** Packed numbers as a typed array. */
export type Cells = InstanceType<(typeof CELLS)[CellKind]>;

/**
 * What a packed column holds: whole numbers, numbers, texts, booleans, bytes, or a block of `size` cells for
 * each record. It is about layout alone, so a value that does not fit stays in the body.
 */
export type ColumnType =
  | 'int'
  | 'real'
  | 'text'
  | 'bool'
  /** Bytes, which the body has as text in one of these two forms. */
  | 'base64'
  | 'hex'
  | { readonly cells: CellKind; readonly size: number };

/** Columns by path into the body, with `.` between keys: `{ 'pulse.rate': 'int' }`. */
export type Shape = Readonly<Record<string, ColumnType>>;

/** A shape for each concept that has one, by `name@version`. */
export type Shapes = Readonly<Record<string, Shape>>;

/**
 * Records that cannot be laid out as a tile, bytes that are not one, or a tile that the log names and does
 * not hold.
 */
export class TileError extends Error {
  override readonly name = 'TileError';
}

const VERSION = 'penlog-tile/2';

/**
 * What a sealed or signed record has in its body besides its links. These are bytes in every tile, whatever
 * the shape says, so that a relay with no shapes stores them as well as their author does.
 */
const ALWAYS: Shape = { '@sealed': 'base64', key: 'hex', signature: 'base64' };

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);

/** The object that holds the last key of a path, or `null`. */
function parentOf(body: unknown, keys: readonly string[]): Obj | null {
  let at = body;
  for (const k of keys.slice(0, -1)) {
    if (!isObj(at) || !Object.hasOwn(at, k)) return null;
    at = at[k];
  }
  return isObj(at) ? at : null;
}

/** The value at a path of a body, or `undefined`. */
export function valueAt(body: unknown, path: string): unknown {
  const keys = path.split('.');
  const last = keys[keys.length - 1] as string;
  const parent = parentOf(body, keys);
  return parent && Object.hasOwn(parent, last) ? parent[last] : undefined;
}

/** The bytes, or `null` when the text is not the one way to write them. */
export function bytesOfBase64(text: unknown): Uint8Array | null {
  if (typeof text !== 'string' || text.length % 4 !== 0) return null;
  // The bits that the last character has to spare are zero.
  if (/=/.test(text.slice(-4)) && !/^(?:.[AQgw]==|..[AEIMQUYcgkosw048]=)$/.test(text.slice(-4)))
    return null;
  try {
    return fromBase64(text);
  } catch {
    return null;
  }
}

const bytesOfHex = (text: unknown): Uint8Array | null =>
  typeof text === 'string' && text.length % 2 === 0 && /^[0-9a-f]*$/.test(text)
    ? hexToBytes(text)
    : null;

const BYTES = {
  base64: { read: bytesOfBase64, text: toBase64 },
  hex: { read: bytesOfHex, text: bytesToHex },
} as const;
const isBytes = (type: unknown): type is keyof typeof BYTES => type === 'base64' || type === 'hex';

/** The value as its column takes it, or `undefined` when it stays in the rest of the body. */
function taken(type: ColumnType, v: unknown): unknown {
  if (isBytes(type)) return BYTES[type].read(v) ?? undefined;
  return v !== undefined && fits(type, v) ? v : undefined;
}

function fits(type: Exclude<ColumnType, 'base64' | 'hex'>, v: unknown): boolean {
  if (type === 'int') return Number.isSafeInteger(v);
  if (type === 'real') return typeof v === 'number';
  if (type === 'text') return typeof v === 'string';
  if (type === 'bool') return typeof v === 'boolean';
  if (!Array.isArray(v) || v.length !== type.size) return false;
  const packed = CELLS[type.cells].from(v as number[]) as Cells;
  for (let i = 0; i < packed.length; i++) if (v[i] !== packed[i]) return false;
  return true;
}

/** Rows a column holds, one bit each. */
const bit = (bits: Uint8Array, i: number): boolean =>
  (((bits[i >> 3] as number) >> (i & 7)) & 1) === 1;

const packed = (a: ArrayBufferView): CborObject =>
  CBOR.Bytes(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));

const texts = (xs: readonly unknown[]): CborObject => CBOR.String(JSON.stringify(xs));

const list = (...items: readonly CborObject[]): CborObject => {
  const out = CBOR.Array();
  for (const x of items) out.add(x);
  return out;
};

/** Bytes of any length, one after another, led by where each ends. */
function run(all: readonly Uint8Array[]): CborObject {
  const ends = new Uint32Array(all.length);
  let at = 0;
  all.forEach((b, i) => (ends[i] = at += b.length));
  const out = new Uint8Array(at);
  all.forEach((b, i) => out.set(b, (ends[i] as number) - b.length));
  return list(packed(ends), CBOR.Bytes(out));
}

const HASH = /^[0-9a-f]{64}$/;
/** Ids: 32 bytes each when all are hashes, and else their text. */
const names = (xs: readonly string[]): CborObject =>
  xs.every((x) => HASH.test(x)) ? CBOR.Bytes(hexToBytes(xs.join(''))) : texts(xs);

/** Texts that repeat: each once, in the order they are first met, and the place of every one. */
function repeated(xs: readonly string[]): CborObject {
  const places = new Map<string, number>();
  const at = Uint32Array.from(xs, (x) => {
    const place = places.get(x) ?? places.size;
    if (place === places.size) places.set(x, place);
    return place;
  });
  // One text for all needs no places.
  return list(
    names([...places.keys()]),
    places.size > 1 ? packed(at) : CBOR.Bytes(new Uint8Array(0)),
  );
}

/** A tile's bytes with their name. */
export interface EncodedTile {
  readonly id: string;
  readonly bytes: Uint8Array;
}

/** The name of a tile: the SHA-256 of its bytes, in hex. */
export const tileId = (bytes: Uint8Array): string => bytesToHex(sha256Bytes(bytes));

/** A record's body nests at most this many lists and objects in one another. */
export const MOST_DEEP = 100;

/** Half of a character that UTF-16 writes in two units, without the other half. UTF-8 cannot hold it. */
const HALF = /\p{Surrogate}/u;
const isWhole = (s: unknown): boolean => typeof s === 'string' && !HALF.test(s);

function isPlain(x: unknown, left: number): boolean {
  if (typeof x === 'number') return Number.isFinite(x);
  if (typeof x !== 'object' || x === null) return true;
  if (left === 0) return false;
  for (const y of Array.isArray(x) ? (x as unknown[]) : Object.values(x))
    if (!isPlain(y, left - 1)) return false;
  return true;
}

/** Whether all text in a value, its keys too, is in whole characters. The value is one `unfit` passed. */
export const hasWholeText = (x: unknown): boolean =>
  typeof x === 'string'
    ? isWhole(x)
    : typeof x !== 'object' ||
      x === null ||
      (Array.isArray(x)
        ? (x as unknown[]).every(hasWholeText)
        : Object.entries(x).every(([k, v]) => isWhole(k) && hasWholeText(v)));

/**
 * Why a record cannot be kept, or `null`. A tile can come from anyone, and what is refused here would
 * otherwise throw where nothing expects it: half a character in a key, or a body too deep to walk.
 */
export function unfit(r: Rec): string | null {
  const { id, concept, author, stamp, entity, refs, body } = r;
  if (![id, concept, author, entity, ...refs.flatMap((x) => [x.role, x.target])].every(isWhole))
    return 'a record names its id, concept, author, entity and refs in whole characters';
  if (!Number.isSafeInteger(stamp)) return `${id}: a stamp is a whole number`;
  if (body === undefined) return `${id}: a record has a body`;
  return isPlain(body, MOST_DEEP)
    ? null
    : `${id}: a body holds finite numbers, and nests at most ${MOST_DEEP} deep`;
}

/** One record's text: keys in order, so equal records are equal text on every engine and device. */
export const textOf = (r: Rec): string => {
  const { id, concept, author, stamp, entity, refs, body } = r;
  const why = unfit(r);
  if (why !== null) throw new TileError(why);
  return canonicalJson({
    id,
    concept,
    author,
    stamp,
    entity,
    refs: refs.map(({ role, target }) => ({ role, target })),
    body,
  });
};

/** The kernel's own copy of a record, with its keys in order. */
export const normal = (r: Rec): Rec => JSON.parse(textOf(r)) as Rec;

/**
 * A body's own copy with its keys in order, as `normal` makes it but without the text in between. `undefined` for one that
 * holds more than plain JSON does, such as a date or a hole in a list: only `normal` says what becomes of that.
 */
export function plainCopy(x: unknown, left: number = MOST_DEEP): unknown {
  if (typeof x === 'string' || typeof x === 'boolean' || x === null) return x;
  // JSON has no negative zero.
  if (typeof x === 'number') return Number.isFinite(x) ? x + 0 : undefined;
  if (typeof x !== 'object' || left === 0 || 'toJSON' in x) return undefined;
  if (Array.isArray(x)) {
    const out: unknown[] = [];
    for (const y of x as unknown[]) {
      const copy = plainCopy(y, left - 1);
      if (copy === undefined) return undefined;
      out.push(copy);
    }
    return out;
  }
  if (Object.getPrototypeOf(x) !== Object.prototype) return undefined;
  const out: Obj = {};
  for (const k of Object.keys(x).sort()) {
    const copy = k === '__proto__' ? undefined : plainCopy((x as Obj)[k], left - 1);
    if (copy === undefined) return undefined;
    out[k] = copy;
  }
  return out;
}

/** Packs records of one concept, in canonical order: the same set and shape give the same bytes. */
export const encodeTile = (records: readonly Rec[], shape: Shape = {}): EncodedTile =>
  packTile(records.map(normal), shape);

/** `encodeTile` for copies that `normal` made for this call alone: it takes them apart. */
export function packTile(copies: Rec[], shape: Shape): EncodedTile {
  const rows = copies.sort(canonical);
  const concept = rows[0]?.concept;
  if (concept === undefined || rows.some((r) => r.concept !== concept))
    throw new TileError('a tile holds records of one concept');

  const columns = CBOR.Array();
  const all: Shape = { ...ALWAYS, ...shape };
  for (const path of Object.keys(all).sort()) {
    const type = all[path] as ColumnType;
    const keys = path.split('.');
    const last = keys[keys.length - 1] as string;
    const bits = new Uint8Array(Math.ceil(rows.length / 8));
    const values: unknown[] = [];
    rows.forEach((r, i) => {
      const v = taken(type, valueAt(r.body, path));
      if (v === undefined) return;
      bits[i >> 3] = (bits[i >> 3] as number) | (1 << (i & 7));
      values.push(v);
      delete (parentOf(r.body, keys) as Obj)[last];
    });
    if (values.length === 0) continue;
    const column = CBOR.Array().add(CBOR.String(path)).add(CBOR.Bytes(bits));
    if (typeof type === 'object') {
      const cells = new CELLS[type.cells](values.length * type.size);
      values.forEach((v, i) => cells.set(v as number[], i * type.size));
      column.add(CBOR.String(type.cells)).add(CBOR.Int(type.size)).add(packed(cells));
    } else {
      column
        .add(CBOR.String(type))
        .add(CBOR.Int(1))
        .add(
          type === 'int' || type === 'real'
            ? packed(Float64Array.from(values as number[]))
            : isBytes(type)
              ? run(values as Uint8Array[])
              : texts(values),
        );
    }
    columns.add(column);
  }
  const refs = rows.flatMap((r) => r.refs);
  let end = 0;
  const bytes = list(
    CBOR.String(VERSION),
    CBOR.String(concept),
    CBOR.Int(rows.length),
    packed(Float64Array.from(rows, (r) => r.stamp)),
    names(rows.map((r) => r.id)),
    repeated(rows.map((r) => r.author)),
    repeated(rows.map((r) => r.entity)),
    list(
      packed(Uint32Array.from(rows, (r) => (end += r.refs.length))),
      repeated(refs.map((x) => x.role)),
      names(refs.map((x) => x.target)),
    ),
    columns,
    texts(rows.map((r) => r.body)),
  ).encode();
  return { id: tileId(bytes), bytes };
}

/**
 * About how many bytes a record takes in a tile, given the length of its text. Hashes and sealed content take
 * less there than as text.
 */
export function sizeIn(text: number, r: Rec): number {
  const body = isObj(r.body) ? r.body : {};
  let saved = 64;
  for (const [path, type] of Object.entries(ALWAYS)) {
    const v = Object.hasOwn(body, path) ? body[path] : undefined;
    if (typeof v === 'string') saved += type === 'hex' ? v.length >> 1 : v.length >> 2;
  }
  return Math.max(text - saved, 1);
}

interface Column {
  readonly path: string;
  /** For each row, its place among the column's values, or -1. */
  readonly places: Int32Array;
  /** A value as the body has it. */
  readonly value: (place: number) => unknown;
  /** Fixed-size blocks of numbers, one after another. */
  readonly blocks?: { readonly size: number; readonly data: Cells };
  /** A value's bytes, in a column of bytes. */
  readonly bytes?: (place: number) => Uint8Array;
}

/** A decoded tile. Its columns are read in place, and a whole record is built only when asked for. */
export class Tile {
  private bodies: unknown[] | null = null;
  constructor(
    readonly id: string,
    readonly concept: string,
    readonly stamps: Float64Array,
    readonly ids: readonly string[],
    readonly authors: readonly string[],
    readonly entities: readonly string[],
    private readonly links: Links,
    private readonly columns: ReadonlyMap<string, Column>,
    private readonly rest: string,
  ) {}

  get count(): number {
    return this.ids.length;
  }

  private restOf(at: number): unknown {
    if (this.bodies === null) {
      let bodies: unknown;
      try {
        bodies = JSON.parse(this.rest);
      } catch {
        bodies = null;
      }
      if (!Array.isArray(bodies) || bodies.length !== this.count)
        throw new TileError('a tile has one body for each record');
      // Before anything walks them, since a body nested deep enough would end the program's stack.
      if (!isPlain(bodies, MOST_DEEP + 1))
        throw new TileError('a tile holds a body that is not fit');
      this.bodies = bodies;
    }
    return this.bodies[at];
  }

  /**
   * The value at a path of one record's body, or `undefined`. The record's own fields are `@id`,
   * `@author`, `@stamp` and `@entity`.
   */
  value(path: string, at: number): unknown {
    if (path === '@stamp') return this.stamps[at];
    if (path === '@id') return this.ids[at];
    if (path === '@entity') return this.entities[at];
    if (path === '@author') return this.authors[at];
    const column = this.columns.get(path);
    const place = column ? (column.places[at] as number) : -1;
    if (column && place >= 0) return column.value(place);
    // When a column lies inside this path the body has to be put together first.
    const inside = `${path}.`;
    for (const p of this.columns.keys())
      if (p.startsWith(inside)) return valueAt(this.body(at), path);
    return valueAt(this.restOf(at), path);
  }

  /** The packed blocks at a path, one after another, and each row's place among them or -1. */
  blockOf(path: string): { places: Int32Array; size: number; data: Cells } | null {
    const column = this.columns.get(path);
    return column?.blocks ? { places: column.places, ...column.blocks } : null;
  }

  /** The cells at a path, read in place where they have a column; `null` if they are not numbers. */
  cells(path: string, at: number): ArrayLike<number> | null {
    const column = this.columns.get(path);
    const place = column ? (column.places[at] as number) : -1;
    if (column?.blocks && place >= 0) return blockAt(column.blocks, place);
    const v = this.value(path, at);
    return Array.isArray(v) && v.every((x) => typeof x === 'number') ? v : null;
  }

  /** The bytes at a path, read in place, or `null` when the row has no bytes in a column there. */
  bytes(path: string, at: number): Uint8Array | null {
    const column = this.columns.get(path);
    const place = column ? (column.places[at] as number) : -1;
    return column?.bytes && place >= 0 ? column.bytes(place) : null;
  }

  body(at: number): unknown {
    const rest = this.restOf(at);
    const own = [...this.columns.values()].filter((c) => (c.places[at] as number) >= 0);
    if (own.length === 0) return structuredClone(rest);
    // Two shapes of one record give one spelling, so its keys go back in order.
    if (isObj(rest) && own.every((c) => !c.path.includes('.'))) {
      const all: [string, unknown][] = Object.entries(rest).map(([k, v]) => [
        k,
        typeof v === 'object' ? structuredClone(v) : v,
      ]);
      for (const c of own) {
        if (Object.hasOwn(rest, c.path)) throw new TileError(`two values for ${c.path}`);
        all.push([c.path, c.value(c.places[at] as number)]);
      }
      return Object.fromEntries(all.sort(([a], [b]) => (a < b ? -1 : 1)));
    }
    const body = structuredClone(rest);
    for (const c of own) {
      const keys = c.path.split('.');
      const parent = parentOf(body, keys);
      if (!parent) throw new TileError(`no place for ${c.path}`);
      Object.defineProperty(parent, keys[keys.length - 1] as string, {
        value: c.value(c.places[at] as number),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return JSON.parse(canonicalJson(body));
  }

  refs(at: number): Relation[] {
    const { ends, roles, targets } = this.links;
    const out: Relation[] = [];
    for (let i = at === 0 ? 0 : (ends[at - 1] as number); i < (ends[at] as number); i++)
      out.push({ role: roles[i] as string, target: targets[i] as string });
    return out;
  }

  /** One record; `bodiless` leaves its body out, as `null`. */
  record(at: number, bodiless = false): Rec {
    return {
      id: this.ids[at] as string,
      concept: this.concept,
      author: this.authors[at] as string,
      stamp: this.stamps[at] as number,
      entity: this.entities[at] as string,
      refs: this.refs(at),
      body: bodiless ? null : this.body(at),
    };
  }
}

/** The refs of all records in one run: where each record's end, and a role and a target for each ref. */
interface Links {
  readonly ends: Uint32Array;
  readonly roles: readonly string[];
  readonly targets: readonly string[];
}

const blockAt = ({ size, data }: { size: number; data: Cells }, place: number): Cells =>
  data.subarray(place * size, (place + 1) * size);

const partsOf = (item: CborObject, count: number): CborObject[] => {
  const parts = (item as CborArray).toArray();
  if (parts.length !== count) throw new TileError(`a part of a tile has not its ${count} parts`);
  return parts;
};

/** `n` texts, or as many as there are. */
function readTexts(item: CborObject, n?: number): string[] {
  const xs: unknown = JSON.parse(item.getString());
  if (!Array.isArray(xs) || xs.length !== (n ?? xs.length) || xs.some((s) => typeof s !== 'string'))
    throw new TileError('a tile has one id, author, entity and body for each record');
  return xs as string[];
}

function readNames(item: CborObject, n?: number): string[] {
  if (!(item instanceof CBOR.Bytes)) return readTexts(item, n);
  const bytes = item.getBytes();
  if (bytes.length !== (n ?? Math.floor(bytes.length / 32)) * 32)
    throw new TileError('a tile has one id for each record');
  const all = bytesToHex(bytes);
  return Array.from({ length: bytes.length / 32 }, (_, i) => all.slice(i * 64, (i + 1) * 64));
}

function readRepeated(item: CborObject, n: number): string[] {
  const [once, at] = partsOf(item, 2) as [CborObject, CborObject];
  const xs = readNames(once);
  const places = xs.length > 1 ? whole(at.getBytes(), n) : new Uint32Array(n);
  if (xs.length <= 1 && at.getBytes().length > 0) throw new TileError('one text needs no places');
  return Array.from(places, (place) => {
    const x = xs[place];
    if (x === undefined) throw new TileError('a place holds no text');
    return x;
  });
}

function whole(bytes: Uint8Array, count: number): Uint32Array {
  if (bytes.byteLength !== count * 4) throw new TileError('a packed column has the wrong length');
  return new Uint32Array(bytes.slice().buffer);
}

/** Where each of `n` runs ends. None ends before the one ahead of it, and the last ends at `last`. */
function readEnds(item: CborObject, n: number, last: number): Uint32Array {
  const ends = whole(item.getBytes(), n);
  if ((ends[n - 1] ?? 0) !== last || ends.some((x, i) => i > 0 && x < (ends[i - 1] as number)))
    throw new TileError('the runs of a column do not follow one another');
  return ends;
}

function readLinks(item: CborObject, n: number): Links {
  const [ends, roles, targets] = partsOf(item, 3) as [CborObject, CborObject, CborObject];
  const all = readNames(targets);
  return {
    ends: readEnds(ends, n, all.length),
    roles: readRepeated(roles, all.length),
    targets: all,
  };
}

function numbers(kind: CellKind, bytes: Uint8Array, count: number): Cells {
  const make = CELLS[kind];
  if (bytes.byteLength !== count * make.BYTES_PER_ELEMENT)
    throw new TileError('a packed column has the wrong length');
  // Copied, so the numbers are aligned whatever the bytes were cut from.
  return new make(bytes.slice().buffer);
}

function decodeColumn(item: CborObject, n: number): Column {
  const [path, bits, kind, size, data] = partsOf(item, 5) as [
    CborObject,
    CborObject,
    CborObject,
    CborObject,
    CborObject,
  ];
  const present = bits.getBytes();
  if (present.length !== Math.ceil(n / 8)) throw new TileError('a column marks every record');
  const places = new Int32Array(n).fill(-1);
  let held = 0;
  for (let i = 0; i < n; i++) if (bit(present, i)) places[i] = held++;
  const type = kind.getString();
  const width = size.getUint32();
  const base = { path: path.getString(), places };
  if (Object.hasOwn(CELLS, type)) {
    const blocks = {
      size: width,
      data: numbers(type as CellKind, data.getBytes(), held * width),
    };
    return { ...base, blocks, value: (place) => [...blockAt(blocks, place)] };
  }
  if (isBytes(type)) {
    const [last, run] = partsOf(data, 2) as [CborObject, CborObject];
    const all = run.getBytes();
    const ends = readEnds(last, held, all.length);
    const bytes = (place: number): Uint8Array =>
      all.subarray(place === 0 ? 0 : ends[place - 1], ends[place]);
    return { ...base, bytes, value: (place) => BYTES[type].text(bytes(place)) };
  }
  if (type === 'int' || type === 'real') {
    const xs = numbers('f64', data.getBytes(), held);
    return { ...base, value: (place) => xs[place] };
  }
  const values: unknown = JSON.parse(data.getString());
  const want = type === 'text' ? 'string' : type === 'bool' ? 'boolean' : null;
  if (
    !want ||
    !Array.isArray(values) ||
    values.length !== held ||
    values.some((v) => typeof v !== want)
  )
    throw new TileError(`a column of ${type} does not hold what it says`);
  return { ...base, value: (place) => (values as unknown[])[place] };
}

/** Reads a tile. Anything that is not one, or was altered since it was named, is a `TileError`. */
export function decodeTile(bytes: Uint8Array, expected?: string): Tile {
  const id = tileId(bytes);
  if (expected !== undefined && id !== expected)
    throw new TileError(`the bytes named ${expected} are ${id}`);
  try {
    const parts = (CBOR.decode(bytes) as CborArray).toArray();
    if (parts.length !== 10 || parts[0]?.getString() !== VERSION)
      throw new TileError(`not a ${VERSION}`);
    const part = (i: number): CborObject => parts[i] as CborObject;
    const n = part(2).getUint32();
    const ids = readNames(part(4), n);
    if (n === 0 || new Set(ids).size !== n) throw new TileError('a tile holds each record once');
    const all = (part(8) as CborArray).toArray().map((c) => decodeColumn(c, n));
    const columns = new Map(all.map((c) => [c.path, c]));
    if (columns.size < all.length) throw new TileError('a tile has one column for each path');
    return new Tile(
      id,
      part(1).getString(),
      numbers('f64', part(3).getBytes(), n) as Float64Array,
      ids,
      readRepeated(part(5), n),
      readRepeated(part(6), n),
      readLinks(part(7), n),
      columns,
      part(9).getString(),
    );
  } catch (e) {
    if (e instanceof TileError) throw e;
    throw new TileError(`not a ${VERSION}: ${(e as Error).message}`);
  }
}
