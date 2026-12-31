/**
 * Vectors, searched exactly unless asked otherwise. A tile keeps its vectors side by side, so a search
 * is one pass over plain numbers. `nearest` can measure only the likely ones, which may miss one.
 * `within` never does, since it promises that its answer only grows.
 *
 * @module
 */

import type { Part, Readable } from '../kernel/log.ts';
import type { Tile } from '../kernel/tile.ts';
import {
  amongNow,
  asHeld,
  standing,
  type Among,
  type AnyVersion,
  type AsHeld,
  type Current,
  type Now,
  type Settled,
} from './answer.ts';
import { searchFar } from './far.ts';
import { likely } from './sketch.ts';

/**
 * How far apart two vectors are: `l2` in a straight line, `cosine` by their angle, `dot` by their product.
 * Less is nearer in all three.
 */
export type Metric = 'l2' | 'cosine' | 'dot';

/** Which vectors to search, and for what. A vector of another length than `to` is passed over. */
export interface VectorQuery extends Omit<Among, 'to'>, Current {
  readonly concept: string;
  readonly path: string;
  readonly to: ArrayLike<number>;
  /** `l2` is the straight-line distance, `cosine` is one less the cosine, `dot` is the product negated. */
  readonly metric?: Metric;
  /** Stamps up to and with this. */
  readonly until?: number;
}

export interface WithinQuery extends VectorQuery {
  readonly distance: number;
}

/** A record that a search found, and how far away it is. */
export interface Hit {
  readonly id: string;
  readonly distance: number;
}

type Found = (tile: Tile, at: number, distance: number) => void;

/** Lengths of a tile's vectors. A tile never changes, so they are worked out once. */
const lengths = new WeakMap<ArrayLike<number>, Float64Array>();
function lengthsOf(data: ArrayLike<number>, size: number): Float64Array {
  let out = lengths.get(data);
  if (!out) {
    out = new Float64Array(data.length / size);
    for (let i = 0, p = 0; i < out.length; i++) {
      let sum = 0;
      for (let j = 0; j < size; j++, p++) sum += (data[p] as number) * (data[p] as number);
      out[i] = Math.sqrt(sum);
    }
    lengths.set(data, out);
  }
  return out;
}

/**
 * The sum of products, or of squared differences, of `to` and the numbers from `start` on. Four sums
 * side by side let the processor work ahead. Every vector is added up in this order, so devices agree
 * to the last digit.
 */
function product(data: ArrayLike<number>, start: number, to: Float64Array): number {
  const size = to.length;
  let [a, b, c, d, j] = [0, 0, 0, 0, 0];
  for (; j + 3 < size; j += 4) {
    a += (data[start + j] as number) * (to[j] as number);
    b += (data[start + j + 1] as number) * (to[j + 1] as number);
    c += (data[start + j + 2] as number) * (to[j + 2] as number);
    d += (data[start + j + 3] as number) * (to[j + 3] as number);
  }
  for (; j < size; j++) a += (data[start + j] as number) * (to[j] as number);
  return a + b + c + d;
}
function squares(data: ArrayLike<number>, start: number, to: Float64Array): number {
  const size = to.length;
  let [a, b, c, d, j] = [0, 0, 0, 0, 0];
  for (; j + 3 < size; j += 4) {
    const p = (data[start + j] as number) - (to[j] as number);
    const q = (data[start + j + 1] as number) - (to[j + 1] as number);
    const r = (data[start + j + 2] as number) - (to[j + 2] as number);
    const s = (data[start + j + 3] as number) - (to[j + 3] as number);
    a += p * p;
    b += q * q;
    c += r * r;
    d += s * s;
  }
  for (; j < size; j++) a += ((data[start + j] as number) - (to[j] as number)) ** 2;
  return a + b + c + d;
}

/**
 * How far the vector at a place is, among vectors that lie side by side. One of only zeros has no cosine, and gives `NaN`. The
 * arithmetic is the same wherever a vector lies, so devices agree.
 */
export function distanceTo(
  q: Pick<VectorQuery, 'to' | 'metric'>,
): (data: ArrayLike<number>, place: number) => number {
  const metric = q.metric ?? 'l2';
  const to = Float64Array.from(q.to);
  const size = to.length;
  const long = Math.sqrt(to.reduce((n, x) => n + x * x, 0));
  return (data, place) =>
    metric === 'l2'
      ? Math.sqrt(squares(data, place * size, to))
      : metric === 'dot'
        ? -product(data, place * size, to)
        : 1 - product(data, place * size, to) / ((lengthsOf(data, size)[place] as number) * long);
}

/** Gives every vector of the right length with its distance. */
function each(parts: readonly Part[], q: VectorQuery, found: Found): void {
  const size = q.to.length;
  const one = distanceTo(q);
  for (const { tile, rows } of parts) {
    const block = tile.blockOf(q.path);
    const packed = block?.size === size ? block : null;
    for (const at of rows) {
      const place = packed ? (packed.places[at] as number) : -1;
      let d: number;
      if (packed && place >= 0) d = one(packed.data, place);
      else {
        const cells = tile.cells(q.path, at);
        if (cells?.length !== size) continue;
        d = one(cells, 0);
      }
      if (!Number.isNaN(d)) found(tile, at, d);
    }
  }
}

interface Candidate extends Hit {
  readonly tile: Tile;
  readonly at: number;
}
export const nearer = (a: Hit, b: Hit): number =>
  a.distance - b.distance || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The rows a search reads. In a search `to` is the vector, so its last stamp is `until`. */
export const searched = (log: Readable, { to: _, until, ...q }: VectorQuery): Promise<Part[]> =>
  amongNow(log, q.concept, { ...q, ...(until !== undefined && { to: until }) });

export const checked = (vector: ArrayLike<number>): void => {
  if (vector.length === 0 || !Array.from(vector).every(Number.isFinite))
    throw new Error('a vector is a list of numbers');
};

/** Every row at most this far away, nearest first. */
export function allWithin(parts: readonly Part[], q: VectorQuery, most: number): Candidate[] {
  const out: Candidate[] = [];
  each(parts, q, (tile, at, distance) => {
    if (distance <= most) out.push({ tile, at, id: tile.ids[at] as string, distance });
  });
  return out.sort(nearer);
}

/** Asks for a quicker search that may miss some. */
export interface Quick {
  /**
   * How many of the likeliest vectors to measure, and never fewer than are asked for. Every one is
   * measured when absent. With it a near one can be missed, and which one can differ between two
   * devices that hold the same records, since each guesses by its own tiles.
   */
  readonly measure?: number;
}

export function counted(k: number, measure?: number): void {
  const whole = (n: number): boolean => Number.isSafeInteger(n) && n > 0;
  if (!whole(k)) throw new Error('k is a whole number above zero');
  if (measure !== undefined && !whole(measure))
    throw new Error('measure is a whole number above zero');
}

/** The `k` nearest rows. */
export function nearestOf(
  parts: readonly Part[],
  q: VectorQuery,
  k: number,
  measure?: number,
): Candidate[] {
  counted(k, measure);
  const some = measure === undefined ? parts : likely(parts, q, Math.max(measure, k));
  let out: Candidate[] = [];
  let worst = Infinity;
  each(some, q, (tile, at, distance) => {
    if (distance > worst) return;
    out.push({ tile, at, id: tile.ids[at] as string, distance });
    if (out.length < 2 * k + 64) return;
    out = out.sort(nearer).slice(0, k);
    worst = out[k - 1]?.distance ?? Infinity;
  });
  return out.sort(nearer).slice(0, k);
}

const hits = (found: readonly Hit[]): Hit[] => found.map(({ id, distance }) => ({ id, distance }));

/**
 * Every vector at most this far away. A later record adds to them and takes none back, unless only the
 * current ones are asked for.
 */
export function within(log: Readable, q: WithinQuery & Now): Promise<AsHeld<Hit[]>>;
export function within(log: Readable, q: WithinQuery & AnyVersion): Promise<Settled<Hit[]>>;
export function within(log: Readable, q: WithinQuery): Promise<Settled<Hit[]> | AsHeld<Hit[]>>;
export async function within(
  log: Readable,
  q: WithinQuery,
): Promise<Settled<Hit[]> | AsHeld<Hit[]>> {
  checked(q.to);
  const far = await searchFar(log, q, { distance: q.distance });
  if (far) return standing(q, hits(far.found), far.parts);
  const parts = await searched(log, q);
  return standing(q, hits(allWithin(parts, q, q.distance)), parts);
}

/** The `k` nearest here. A nearer one may still arrive, so the answer names what it was read from. */
export async function nearest(
  log: Readable,
  q: VectorQuery & Quick & { readonly k: number },
): Promise<AsHeld<Hit[]>> {
  checked(q.to);
  const far = await searchFar(log, q, q);
  if (far) return asHeld(hits(far.found), far.parts);
  const parts = await searched(log, q);
  return asHeld(hits(nearestOf(parts, q, q.k, q.measure)), parts);
}
