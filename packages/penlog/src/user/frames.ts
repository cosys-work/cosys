/**
 * A list of numbers over all versions of an entity, as two tensors:
 *
 *     pool   [leaves, leaf]         each leaf once, in the narrowest kind of number that holds them all
 *     index  [versions, per list]   which leaf of the pool stands at each place of each version
 *
 * This is a persistent vector of a functional language with its pointers written as a column of numbers. A version is
 * `pool[index[v]]`, one gather in any tensor library, whatever came before it. A version costs the leaves that changed and its
 * row of the index, and two versions are compared by their rows alone.
 *
 * @module
 */

import { PenError, type Rec } from '@cosys/meta';

import { kindOf } from '../kernel/content.ts';
import { CELLS, valueAt, type CellKind, type Cells } from '../kernel/tile.ts';
import { changesIn, inListOf, isDiff } from '../kernel/diff.ts';
import { baseOf as baseIdOf, type Wholes } from '../kernel/wholes.ts';
import type { Unmade } from './diff-records.ts';

/** A list of numbers over the versions of an entity. */
export interface Frames {
  /** The versions, by stamp and then by id: one for each row of the index. */
  readonly ids: readonly string[];
  readonly stamps: Float64Array;
  /** How many numbers each version has, and how many a leaf has. The last leaf is filled up with zeros. */
  readonly length: number;
  readonly leaf: number;
  readonly cells: CellKind;
  readonly pool: Cells;
  readonly index: Uint32Array;
}

const LEAF = 64;

const perList = (f: Pick<Frames, 'length' | 'leaf'>): number => Math.ceil(f.length / f.leaf);

/** The numbers of one version, by its place among `ids`. */
export function frame(f: Frames, at: number): Cells {
  if (!Number.isInteger(at) || at < 0 || at >= f.ids.length)
    throw new PenError(`there is no version ${at}`);
  const out = new CELLS[f.cells](f.length);
  copy(f, at, out, 0);
  return out;
}

/** All versions as one array of versions by numbers, such as `[time, cells]`. */
export function stacked(f: Frames): { readonly shape: [number, number]; readonly data: Cells } {
  const data = new CELLS[f.cells](f.ids.length * f.length);
  for (let v = 0; v < f.ids.length; v++) copy(f, v, data, v * f.length);
  return { shape: [f.ids.length, f.length], data };
}

function copy(f: Frames, at: number, out: Cells, from: number): void {
  const per = perList(f);
  for (let i = 0; i < per; i++) {
    const start = (f.index[at * per + i] as number) * f.leaf;
    const count = Math.min(f.leaf, f.length - i * f.leaf);
    out.set(f.pool.subarray(start, start + count), from + i * f.leaf);
  }
}

/**
 * The places of the leaves that may differ between two versions. Only the index is looked at. A leaf that changed and changed
 * back is named too.
 */
export function changedLeaves(f: Frames, a: number, b: number): number[] {
  const per = perList(f);
  return Array.from({ length: per }, (_, i) => i).filter(
    (i) => f.index[a * per + i] !== f.index[b * per + i],
  );
}

const startsWith = (path: readonly unknown[], with_: readonly unknown[]): boolean =>
  with_.length <= path.length && with_.every((x, i) => x === path[i]);

/** The leaves that come to a list of numbers as its versions are gone through. */
class Pool {
  readonly leaves: number[][] = [];
  constructor(readonly leaf: number) {}

  /** The row of a list, with the leaves of `like` where they are the same. */
  row(list: readonly number[], like: Uint32Array | undefined): Uint32Array {
    const row = new Uint32Array(Math.ceil(list.length / this.leaf));
    for (let i = 0; i < row.length; i++) {
      const own = list.slice(i * this.leaf, (i + 1) * this.leaf);
      const was = like?.[i];
      row[i] = was !== undefined && this.same(was, own) ? was : this.add(own);
    }
    return row;
  }

  /** `row` with other numbers in some places. */
  patched(
    row: Uint32Array,
    length: number,
    leaf: number,
    at: readonly number[],
    v: readonly number[],
  ): Uint32Array {
    const out = row.slice();
    const fresh = new Map<number, number[]>();
    let from = 0;
    for (const place of at) {
      const end = Math.min((place + 1) * leaf, length);
      for (let i = place * leaf; i < end; i++) {
        const mine = Math.floor(i / this.leaf);
        let own = fresh.get(mine);
        if (!own) fresh.set(mine, (own = (this.leaves[row[mine] as number] as number[]).slice()));
        own[i % this.leaf] = v[from++] as number;
      }
    }
    for (const [i, own] of fresh) if (!this.same(row[i] as number, own)) out[i] = this.add(own);
    return out;
  }

  private same(at: number, own: readonly number[]): boolean {
    const was = this.leaves[at] as number[];
    return was.length === own.length && was.every((x, i) => x === own[i]);
  }

  private add(own: number[]): number {
    return this.leaves.push(own) - 1;
  }
}

/** The numbers at a path in these versions of one entity. */
export async function framesOf(
  versions: readonly Rec[],
  path: string,
  leaf = LEAF,
  wholes: Wholes,
): Promise<{ readonly frames: Frames; readonly without: Unmade[] }> {
  if (!Number.isSafeInteger(leaf) || leaf < 1) throw new PenError('a leaf has one number or more');
  const keys = path.split('.');
  const pool = new Pool(leaf);
  const rows = new Map<string, Uint32Array>();
  const without = new Map<string, string>();
  let length: number | null = null;

  const whole = async (r: Rec, like: Uint32Array | undefined): Promise<Uint32Array | string> => {
    const made = (await wholes.of([r])).get(r.id);
    if (!made || 'why' in made) return made?.why ?? 'it cannot be read';
    const list = valueAt(made.body, path);
    if (!Array.isArray(list) || !list.every((x) => typeof x === 'number'))
      return `it has no list of numbers at ${path}`;
    length ??= list.length;
    if (list.length !== length)
      throw new PenError(
        `${path} has ${length} numbers in one version and ${list.length} in another, so they are no one array`,
      );
    return pool.row(list, like);
  };
  /** The row of a version, given the one that it was made of. */
  const rowOf = async (r: Rec, base: Uint32Array | undefined): Promise<Uint32Array | string> => {
    if (!isDiff(r.body) || base === undefined || length === null) return whole(r, base);
    const { put, cut, splice, cells } = changesIn(r.body);
    const other = [...put, ...splice].map(([p]) => p).concat(cut);
    // A change above or inside the list, other than of its leaves, is looked at whole.
    if (other.some((p) => startsWith(keys, p) || startsWith(p, keys))) return whole(r, base);
    const own = cells.find(([p]) => p.length === keys.length && startsWith(p, keys));
    if (!own) return base;
    const [, size, at, v] = own;
    // What does not fit is told as it is when the version is made whole.
    return inListOf(length, size, at, v) ? pool.patched(base, length, size, at, v) : whole(r, base);
  };

  const held = new Map(versions.map((r) => [r.id, r]));
  const baseOf = (r: Rec): Rec | undefined => held.get(baseIdOf(r) ?? '');
  for (const last of versions) {
    // Stamps are their writers' own, so a version can be stamped before the one it was made of.
    const up: Rec[] = [];
    const seen = new Set<string>();
    for (
      let r: Rec | undefined = last;
      r && !rows.has(r.id) && !without.has(r.id) && !seen.has(r.id);
      r = baseOf(r)
    ) {
      seen.add(r.id);
      up.push(r);
    }
    for (const r of up.reverse()) {
      const base = baseOf(r);
      const row = await rowOf(r, base && rows.get(base.id));
      if (typeof row === 'string') without.set(r.id, row);
      else rows.set(r.id, row);
    }
  }

  const mine = versions.filter((r) => rows.has(r.id));
  const per = Math.ceil((length ?? 0) / leaf);
  const index = new Uint32Array(mine.length * per);
  mine.forEach((r, v) => index.set(rows.get(r.id) as Uint32Array, v * per));
  const kinds = new Set(pool.leaves.map((x) => kindOf(x)));
  const cells = widest(kinds);
  const data = new CELLS[cells](pool.leaves.length * leaf);
  pool.leaves.forEach((x, i) => data.set(x, i * leaf));
  return {
    frames: {
      ids: mine.map((r) => r.id),
      stamps: Float64Array.from(mine, (r) => r.stamp),
      ...{ length: length ?? 0, leaf, cells, pool: data, index },
    },
    without: [...without].map(([id, why]) => ({ id, why })),
  };
}

/** The narrowest kind that holds all that each of these does. */
function widest(kinds: ReadonlySet<CellKind | null>): CellKind {
  const has = (k: CellKind): boolean => kinds.has(k);
  if (has('f64') || (has('f32') && has('i32'))) return 'f64';
  return (['f32', 'i32', 'i16', 'u8'] as const).find(has) ?? 'u8';
}
