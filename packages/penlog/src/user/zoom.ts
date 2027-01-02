/**
 * Smaller copies of an array, for looking at much of it at once. Each cell of a copy stands for a few cells of the
 * original, and each of its blocks is a record `made-from` the blocks it was worked out from, so a redaction of one of them
 * takes it along.
 *
 * @module
 */

import type { Draft } from '../kernel/sealed.ts';
import { MADE_FROM, type Readable } from '../kernel/log.ts';
import { AbsentBlock, blocksIn, oldOf, slice, type Dense, type Grid } from './arrays.ts';
import { putBlock } from './blocks.ts';
import type { Pieces } from './files.ts';
import { cellsOf, stridesOf, type Box } from './shape.ts';

/** What a cell of a copy says of those it stands for. `first` suits cells that name a class. */
export type Shown = 'mean' | 'least' | 'greatest' | 'first';

/** One cell for every `by[0]` by `by[1]` and so on. Unknown cells are passed over, and a cell with no other is unknown. */
export function shrunk(x: Dense, by: readonly number[], shown: Shown = 'mean'): Dense {
  if (by.length !== x.shape.length || !by.every((n) => Number.isSafeInteger(n) && n > 0))
    throw new Error('an array is shrunk by a whole number above zero on each axis');
  const shape = x.shape.map((n, i) => Math.ceil(n / (by[i] as number)));
  const strides = stridesOf(shape);
  const data = new Float64Array(cellsOf(shape)).fill(shown === 'mean' ? 0 : NaN);
  const known = new Uint32Array(data.length);
  // Each axis alone says how far it moves the place in the copy.
  const at = x.shape.map(() => 0);
  for (const cell of x.data) {
    const to = at.reduce(
      (n, a, i) => n + Math.floor(a / (by[i] as number)) * (strides[i] as number),
      0,
    );
    if (!Number.isNaN(cell)) {
      const had = data[to] as number;
      if (shown === 'mean') data[to] = had + cell;
      else if (known[to] === 0) data[to] = cell;
      else if (shown === 'least') data[to] = Math.min(had, cell);
      else if (shown === 'greatest') data[to] = Math.max(had, cell);
      known[to] = (known[to] as number) + 1;
    }
    for (let axis = at.length - 1; axis >= 0; axis--) {
      at[axis] = (at[axis] as number) + 1;
      if ((at[axis] as number) < (x.shape[axis] as number)) break;
      at[axis] = 0;
    }
  }
  if (shown === 'mean')
    for (let i = 0; i < data.length; i++) data[i] = (data[i] as number) / (known[i] as number);
  return { shape, data };
}

export interface Smaller {
  /** Where the copy goes, a concept of its own for each. Its blocks may have any size, and its places count cells of the copy. */
  readonly to: Grid;
  /** How many cells of the original, on each axis, one of the copy stands for. */
  readonly by: readonly number[];
  readonly shown?: Shown;
  readonly pieces: Pieces;
  readonly entity: string;
  readonly stamp: number;
}

/** Writes at a path. A name that every object already has would lead out of the body, so such a path is refused. */
const inside = (path: string, value: unknown, body: Record<string, unknown>): void => {
  const keys = path.split('.');
  const last = keys.pop() as string;
  let at = body;
  for (const k of keys) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype')
      throw new Error(`"${path}" cannot be written: "${k}" is a name that every object has`);
    at = (at[k] ??= {}) as Record<string, unknown>;
  }
  if (last === '__proto__')
    throw new Error(`"${path}" cannot be written: "${last}" is a name that every object has`);
  at[last] = value;
};

/**
 * The blocks of a copy that are not there yet, or that were made from other blocks than are current now. Those replace
 * the ones before. Append what it gives, and ask again when the original has grown. A copy of a copy is made the same way.
 */
export async function smaller(log: Readable, from: Grid, o: Smaller): Promise<Draft[]> {
  const { to, by } = o;
  if (to.axes.length !== from.axes.length || by.length !== from.axes.length)
    throw new Error('a copy has the axes of the original');
  const now = { ...from, current: true };
  const old = await oldOf(log, now);
  /** The blocks of the copy that something lies in. */
  const wanted = new Map<string, number[]>();
  for (const { tile, rows } of await log.parts([from.concept]))
    for (const at of rows) {
      const start = from.axes.map((x) => tile.value(x.path, at));
      if (!start.every((x): x is number => Number.isSafeInteger(x))) continue;
      const ends = start.map((s, i) => {
        const step = (by[i] as number) * (to.axes[i] as Grid['axes'][number]).size;
        const last = s + (from.axes[i] as Grid['axes'][number]).size - 1;
        return [Math.floor(s / step), Math.floor(last / step) + 1] as const;
      });
      const spans = ends.map(([a, b]) => b - a);
      for (let n = 0; n < cellsOf(spans); n++) {
        let left = n;
        const block = [...spans].map(() => 0);
        for (let i = spans.length - 1; i >= 0; i--) {
          const span = spans[i] as number;
          block[i] = (ends[i] as readonly [number, number])[0] + (left % span);
          left = Math.floor(left / span);
        }
        wanted.set(block.join(), block);
      }
    }
  const made = await copiesIn(log, to);
  const out: Draft[] = [];
  // By their places, and not as their records happened to come.
  const inOrder = [...wanted.values()].sort(
    (a, b) => a.map((n, i) => n - (b[i] as number)).find((d) => d !== 0) ?? 0,
  );
  for (const block of inOrder) {
    const start = block.map((n, i) => n * (to.axes[i] as Grid['axes'][number]).size);
    const box: Box = start.map((s, i) => {
      const [step, { size }] = [by[i] as number, to.axes[i] as Grid['axes'][number]];
      return [s * step, (s + size) * step];
    });
    const sources = (await sourcesIn(log, now, box, old)).join();
    if (sources === '') continue;
    const before = made.get(start.join()) ?? [];
    if (before.some((x) => x.sources === sources)) continue;
    const { value } = await slice(log, now, box);
    if (value.absent.length > 0) throw new AbsentBlock(value.absent[0] as string);
    const { data, shape } = shrunk(value, by, o.shown);
    const body: Record<string, unknown> = {};
    to.axes.forEach((x, i) => inside(x.path, start[i], body));
    inside(to.cells, await putBlock(o.pieces, { shape, data }), body);
    out.push({
      concept: to.concept,
      stamp: o.stamp,
      entity: o.entity,
      refs: [
        ...sources.split(',').map((target) => ({ role: MADE_FROM, target })),
        ...before.map((x) => ({ role: 'supersedes', target: x.id })),
      ],
      body: body as Draft['body'],
    });
  }
  return out;
}

/** The current blocks of a copy by where they begin, each with what it was made from. */
async function copiesIn(
  log: Readable,
  to: Grid,
): Promise<Map<string, { readonly id: string; readonly sources: string }[]>> {
  const old = await oldOf(log, { ...to, current: true });
  const out = new Map<string, { id: string; sources: string }[]>();
  for (const { tile, rows } of await log.parts([to.concept]))
    for (const at of rows) {
      const id = tile.ids[at] as string;
      if (old.has(id)) continue;
      const start = to.axes.map((x) => tile.value(x.path, at)).join();
      const from = tile.refs(at).filter((x) => x.role === MADE_FROM);
      const copy = {
        id,
        sources: from
          .map((x) => x.target)
          .sort()
          .join(),
      };
      out.set(start, [...(out.get(start) ?? []), copy]);
    }
  return out;
}

async function sourcesIn(
  log: Readable,
  grid: Grid,
  box: Box,
  old: ReadonlySet<string>,
): Promise<string[]> {
  const { blocks, absent } = await blocksIn(log, grid, box, old);
  return [...blocks.map((x) => x.id), ...absent].sort();
}
