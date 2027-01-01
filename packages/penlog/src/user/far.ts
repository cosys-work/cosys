/**
 * Vectors of a concept that is larger than memory. Of each tile there is a note with a sketch of its vectors, which takes a
 * tenth of the room, and the vectors themselves lie in small notes beside it. A sketch says that a vector cannot be nearer
 * than so far, so a search reads only those that may be near enough, and misses none.
 *
 * @module
 */

import { bytesToHex, hexToBytes } from '@cosys/crypto';

import { closedRows, type Part, type Ranges, type Readable } from '../kernel/log.ts';
import type { NoteKind } from '../kernel/notes.ts';
import { CELLS, type CellKind, type Tile } from '../kernel/tile.ts';
import { SUPERSEDES } from './answer.ts';
import { askedOf, measuredBy, sketchOf, widthOf, type Sketch } from './sketch.ts';
import { only, type RowsOf } from './table.ts';
import { counted, distanceTo, nearer, type Hit, type VectorQuery } from './vectors.ts';

/** What a reader wants to know of each row beside its vector, such as which record it was made from. */
export interface Label {
  readonly name: string;
  readonly of: (tile: Tile, at: number) => string;
}

/** Bytes of vectors in one note, so that reading one vector does not bring many. */
const NOTE = 1 << 14;
/** Notes read at once. */
const AT_ONCE = 64;
const ID_BYTES = 32;
const ID = /^[0-9a-f]{64}$/;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** What leads a first note. The numbers after it are as long as this says. */
interface Lead {
  readonly kind: CellKind;
  readonly rows: number;
  /** How many of them have a vector. */
  readonly count: number;
  /** Vectors in each of the other notes. */
  readonly each: number;
  /** `null` when they are hashes, which follow as bytes. */
  readonly ids: readonly string[] | null;
  readonly labels: readonly string[] | null;
  /** The records that rows of this tile supersede. */
  readonly over: readonly (readonly [at: number, target: string])[];
}

/** In memory of its own, from its first byte. `slice` of what a Node driver gives is no copy. */
const copied = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(bytes.length);
  out.set(bytes);
  return out;
};

const packed = (all: readonly ArrayBufferView[]): Uint8Array => {
  const out = new Uint8Array(all.reduce((n, x) => n + x.byteLength, 0));
  let at = 0;
  for (const x of all) {
    out.set(new Uint8Array(x.buffer, x.byteOffset, x.byteLength), at);
    at += x.byteLength;
  }
  return out;
};

/**
 * The rows that have a vector, near ones beside each other, so that those near a question lie in few notes. They are halved
 * between two that are far apart until a half fits in a note.
 */
function together(cells: readonly (ArrayLike<number> | null)[], each: number): number[] {
  const out: number[] = [];
  const halve = (rows: number[]): void => {
    if (rows.length <= each) {
      for (const at of rows) out.push(at);
      return;
    }
    const vector = (at: number): ArrayLike<number> => cells[at] as ArrayLike<number>;
    const farthest = (from: ArrayLike<number>): ArrayLike<number> => {
      const away = distanceTo({ to: from });
      let [best, most] = [rows[0] as number, -1];
      for (const at of rows) {
        const d = away(vector(at), 0);
        if (d > most) [best, most] = [at, d];
      }
      return vector(best);
    };
    const one = farthest(vector(rows[0] as number));
    const other = farthest(one);
    const along = distanceTo({
      to: Float64Array.from(one, (x, i) => x - (other[i] as number)),
      metric: 'dot',
    });
    const by = new Map(rows.map((at) => [at, along(vector(at), 0)]));
    rows.sort((a, b) => (by.get(a) as number) - (by.get(b) as number) || a - b);
    // Whole notes on the left, so that no note but the last is part full.
    const half = Math.ceil(rows.length / each / 2) * each;
    halve(rows.slice(0, half));
    halve(rows.slice(half));
  };
  halve(cells.flatMap((v, at) => (v ? [at] : [])));
  return out;
}

function kindFor(path: string, size: number, label?: Label): NoteKind {
  return {
    name: `vectors/1 ${JSON.stringify([path, size, label?.name ?? null])}`,
    make: (tile) => {
      const every = Array.from({ length: tile.count }, (_, at) => at);
      const cells = every.map((at) => {
        const v = tile.cells(path, at);
        return v?.length === size ? v : null;
      });
      const places = new Int32Array(tile.count).fill(-1);
      const block = tile.blockOf(path);
      const whole = block && cells.every((v, at) => !v || (block.places[at] as number) >= 0);
      const kinds = Object.keys(CELLS) as CellKind[];
      const kind = (whole && kinds.find((k) => block.data instanceof CELLS[k])) || 'f64';
      const each = Math.max(1, Math.floor(NOTE / (size * CELLS[kind].BYTES_PER_ELEMENT)));
      const order = together(cells, each);
      const count = order.length;
      const data = new CELLS[kind](count * size);
      order.forEach((at, place) => {
        places[at] = place;
        data.set(cells[at] as ArrayLike<number>, place * size);
      });
      const hashes = tile.ids.every((id) => ID.test(id));
      const lead: Lead = {
        kind,
        rows: tile.count,
        count,
        each,
        ids: hashes ? null : tile.ids,
        labels: label ? every.map((at) => label.of(tile, at)) : null,
        over: every.flatMap((at) =>
          tile.refs(at).flatMap((x) => (x.role === SUPERSEDES ? [[at, x.target] as const] : [])),
        ),
      };
      const text = encoder.encode(JSON.stringify(lead));
      const s = sketchOf(data, size);
      return [
        packed([
          Uint32Array.of(text.length),
          text,
          ...(hashes ? tile.ids.map(hexToBytes) : []),
          Float64Array.from(tile.stamps),
          places,
          ...[s.middle, s.bits, s.signs, s.scale, s.away, s.along, s.length],
        ]),
        ...Array.from({ length: Math.ceil(count / each) }, (_, i) =>
          packed([data.subarray(i * each * size, (i + 1) * each * size)]),
        ),
      ];
    },
  };
}

interface First extends Omit<Lead, 'ids'> {
  readonly idAt: (at: number) => string;
  readonly ids: () => readonly string[];
  readonly stamps: Float64Array;
  /** For each row the place of its vector, or -1. */
  readonly places: Int32Array;
  readonly sketch: Sketch;
}

/** Notes at hand are read once. */
const firsts = new WeakMap<Uint8Array, First>();
function firstOf(note: Uint8Array, size: number): First {
  const known = firsts.get(note);
  if (known) return known;
  let at = 0;
  const bytes = (n: number): Uint8Array<ArrayBuffer> => copied(note.subarray(at, (at += n)));
  const numbers = (n: number): Float64Array => new Float64Array(bytes(8 * n).buffer);
  const [length = 0] = new Uint32Array(bytes(4).buffer);
  const { ids, ...lead } = JSON.parse(decoder.decode(bytes(length))) as Lead;
  const { rows, count } = lead;
  const hashes = ids ? null : bytes(ID_BYTES * rows);
  const idAt = (i: number): string =>
    hashes
      ? bytesToHex(hashes.subarray(i * ID_BYTES, (i + 1) * ID_BYTES))
      : ((ids as readonly string[])[i] as string);
  const wide = widthOf(size);
  const stamps = numbers(rows);
  const places = new Int32Array(bytes(4 * rows).buffer);
  const middle = numbers(wide);
  const out: First = {
    ...lead,
    idAt,
    ids: () => ids ?? Array.from({ length: rows }, (_, i) => idAt(i)),
    stamps,
    places,
    sketch: {
      wide,
      middle,
      square: middle.reduce((t, m) => t + m * m, 0),
      bits: bytes((count * wide) / 8),
      signs: numbers(count),
      scale: numbers(count),
      away: numbers(count),
      along: numbers(count),
      length: numbers(count),
    },
  };
  firsts.set(note, out);
  return out;
}

export interface FarHit extends Hit {
  readonly label: string;
}

/** Either the nearest, all of them measured or only the likeliest, or all within a distance. */
export type Want =
  { readonly k: number; readonly measure?: number } | { readonly distance: number };

interface Row {
  readonly tile: number;
  readonly at: number;
  readonly place: number;
  /** A guess at the distance, or the least it can be. */
  readonly by: number;
}

interface InNote {
  readonly asked: readonly [tile: string, at: number];
  readonly rows: Row[];
  /** What the first of them, which is the nearest by it, has. */
  readonly by: number;
}

/**
 * Searches by the notes, or gives `null` when the concept fits in memory or keeps none. With a `label`, only the rows whose
 * label passes `test` are looked at.
 */
export async function searchFar(
  log: Readable,
  q: VectorQuery,
  want: Want,
  label?: Label,
  test: (label: string) => boolean = () => true,
): Promise<{ readonly found: FarHit[]; readonly parts: RowsOf[] } | null> {
  // What a record holds is not in the notes, so a search by it reads the tiles that may match.
  if (!log.notes || q.entity !== undefined || q.where !== undefined) return null;
  if ('k' in want) counted(want.k, want.measure);
  const size = q.to.length;
  const low = q.from ?? -Infinity;
  const high = Math.min(q.until ?? Infinity, q.asOf ?? Infinity);
  const kind = kindFor(q.path, size, label);
  // A correction may be stamped later than what is asked for, so then every tile is looked at.
  const ranges: Ranges =
    q.current || (low === -Infinity && high === Infinity)
      ? {}
      : { '@stamp': [low === -Infinity ? null : low, high === Infinity ? null : high] };
  for (;;) {
    const notes = await log.notes(q.concept, kind, ranges);
    if (!notes) return null;
    const tiles = notes.tiles.map((t) => ({ ...t, first: firstOf(t.first, size) }));
    const old = new Set<string>();
    if (q.current)
      for (const { first, rows, closed } of tiles) {
        if (first.over.length === 0) continue;
        const here = new Set([...rows, ...closedRows(closed)]);
        for (const [at, target] of first.over)
          if (here.has(at) && (first.stamps[at] as number) <= (q.asOf ?? Infinity)) old.add(target);
      }
    const parts = tiles.map(({ id, rows, closed, first }): RowsOf => {
      // The names are written out only for an answer that has to name some of the rows.
      let ids: readonly string[] | undefined;
      const tile = {
        id,
        count: first.rows,
        get ids() {
          return (ids ??= first.ids());
        },
      };
      const part = { tile, rows, ...(closed && { closed }) } as unknown as Part;
      const { stamps } = first;
      const inTime =
        low === -Infinity && high === Infinity
          ? part
          : only(part, (at) => (stamps[at] as number) >= low && (stamps[at] as number) <= high);
      const { labels } = first;
      const wanted = (at: number): boolean =>
        (old.size === 0 || !old.has(first.idAt(at))) && (!labels || test(labels[at] as string));
      return old.size === 0 && !labels ? inTime : { ...inTime, rows: inTime.rows.filter(wanted) };
    });
    const asked = askedOf(q);
    const measures = tiles.map(({ first }) => measuredBy(first.sketch, asked));
    /** The rows to look at, with what `by` says of each, unless it is more than `most`. */
    const rowsBy = (by: 'guess' | 'least', most: number): Row[] => {
      const out: Row[] = [];
      parts.forEach(({ rows }, tile) => {
        const { places } = (tiles[tile] as (typeof tiles)[number]).first;
        const of = (measures[tile] as (typeof measures)[number])[by];
        for (const at of rows) {
          const place = places[at] as number;
          if (place < 0) continue;
          const x = of(place);
          if (x <= most) out.push({ tile, at, place, by: x });
        }
      });
      return out.sort((a, b) => a.by - b.by);
    };
    const distance = distanceTo(q);
    let found: FarHit[] = [];
    const done = new Set<string>();
    /** Reads the vectors of these rows and measures them, each note once, until it is `enough`. `false` when something was closed meanwhile. */
    const measure = async (
      rows: readonly Row[],
      enough: (by: number) => boolean = () => false,
    ): Promise<boolean> => {
      const byNote = new Map<string, InNote>();
      for (const row of rows) {
        const { id, first } = tiles[row.tile] as (typeof tiles)[number];
        const name = `${row.tile} ${row.at}`;
        if (done.has(name)) continue;
        done.add(name);
        // The first note is the one with the sketch.
        const n = 1 + Math.floor(row.place / first.each);
        const had = byNote.get(`${id} ${n}`);
        if (had) had.rows.push(row);
        else byNote.set(`${id} ${n}`, { asked: [id, n], rows: [row], by: row.by });
      }
      const all = [...byNote.values()];
      for (let i = 0; i < all.length && !enough((all[i] as InNote).by); i += AT_ONCE) {
        const some = all.slice(i, i + AT_ONCE);
        const read = await notes.read(some.map((x) => x.asked));
        if (!read) return false;
        some.forEach(({ rows }, j) => {
          const { first } = tiles[(rows[0] as Row).tile] as (typeof tiles)[number];
          const data = new CELLS[first.kind](copied(read[j] as Uint8Array).buffer);
          for (const { at, place } of rows) {
            const d = distance(data, place % first.each);
            if (!Number.isNaN(d))
              found.push({ id: first.idAt(at), distance: d, label: first.labels?.[at] ?? '' });
          }
        });
      }
      return true;
    };
    if ('distance' in want) {
      if (!(await measure(rowsBy('least', want.distance)))) continue;
      found = found.filter((x) => x.distance <= want.distance).sort(nearer);
      return { found, parts };
    }
    const { k } = want;
    const most = Math.max(k, want.measure ?? 0);
    if (!(await measure(rowsBy('guess', Infinity).slice(0, most)))) continue;
    found = found.sort(nearer).slice(0, k);
    if (want.measure !== undefined) return { found, parts };
    // The likeliest say how near is near enough, and then only what may be nearer is read, the likeliest first.
    const rest = rowsBy('least', found.length < k ? Infinity : (found[k - 1] as FarHit).distance);
    const whole = await measure(rest, (least) => {
      found = found.sort(nearer).slice(0, k);
      return found.length === k && least > (found[k - 1] as FarHit).distance;
    });
    found = found.sort(nearer).slice(0, k);
    if (whole) return { found, parts };
  }
}
