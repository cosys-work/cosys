/**
 * Arrays of numbers kept as blocks, and arithmetic on them. A record holds one block and says where its
 * first cell lies.
 *
 * A cell that no record gives, or that two records give differently, is unknown. It is `NaN`, it is
 * counted, and whatever is worked out from it is unknown too. Cells are always taken in the order of
 * the array, never as they arrived, so devices that hold the same records get the same digits.
 *
 * @module
 */

import type { Part, Range, Readable } from '../kernel/log.ts';
import {
  asHeld,
  rowsIn,
  standing,
  superseded,
  together,
  without,
  type AnyVersion,
  type AsHeld,
  type Current,
  type Now,
  type Settled,
} from './answer.ts';
import { only } from './table.ts';

/**
 * An array kept as blocks: each record holds one, and says where its first cell lies. With `current`, a block
 * that supersedes another takes its place, so a new version repeats only the blocks that changed.
 */
export interface Grid extends Current {
  readonly concept: string;
  /** For each axis, the path of the whole number where a block begins, and the block's length. */
  readonly axes: readonly { readonly path: string; readonly size: number }[];
  /** The path of the cells, the last axis running fastest. */
  readonly cells: string;
}

/** From `low` up to but not including `high`, on each axis. */
export type Box = readonly (readonly [low: number, high: number])[];

/** Numbers in memory, the last axis running fastest. */
export interface Dense {
  readonly shape: readonly number[];
  /** `NaN` where a cell is unknown. */
  readonly data: Float64Array;
}

/**
 * The part of an array that lies in a box, with what is not known of it. A cell that is missing or contested
 * is `NaN`.
 */
export interface Slice extends Dense {
  /** Cells no record gives. It only falls. */
  readonly missing: number;
  /** Pairs of records that give one cell two values. Which holds is a choice, and nobody has signed it. */
  readonly contested: readonly (readonly [string, string])[];
}

const cellsOf = (shape: readonly number[]): number => shape.reduce((n, s) => n * s, 1);

/** For each axis, how far apart two neighbours on it lie. */
function stridesOf(shape: readonly number[]): number[] {
  const out = new Array<number>(shape.length);
  for (let i = shape.length - 1, n = 1; i >= 0; n *= shape[i--] as number) out[i] = n;
  return out;
}

/** The place of every cell of `shape`, in order, in an array where the axes lie `strides` apart. */
function placesOf(shape: readonly number[], strides: readonly number[]): Int32Array {
  const out = new Int32Array(cellsOf(shape));
  let filled = 1;
  for (let i = shape.length - 1; i >= 0; i--) {
    // What is filled so far is repeated for each step along this axis.
    for (let k = 1; k < (shape[i] as number); k++)
      for (let j = 0; j < filled; j++)
        out[k * filled + j] = (out[j] as number) + k * (strides[i] as number);
    filled *= shape[i] as number;
  }
  return out;
}

interface Block {
  readonly id: string;
  readonly cells: ArrayLike<number>;
  /** Calls back for each run of neighbouring cells inside the box. */
  runs(found: (source: number, target: number, length: number) => void): void;
}

type Old = ReadonlySet<string>;
/** The blocks to leave out. An operation finds them once, and not again for each share it reads. */
const oldOf = async (log: Readable, { concept, current, asOf }: Grid): Promise<Old> =>
  current ? superseded(log, concept, asOf) : new Set();
const upTo = (p: Part, asOf: number): Part =>
  only(p, (at) => (p.tile.stamps[at] as number) <= asOf);

/** Every block of the version, whether or not it touches the box. */
async function allOf(log: Readable, grid: Grid, old: Old): Promise<Part[]> {
  const { concept, asOf } = grid;
  const parts = await log.parts([concept], asOf === undefined ? {} : { '@stamp': [null, asOf] });
  return without(asOf === undefined ? parts : parts.map((p) => upTo(p, asOf)), old);
}

/** The blocks that touch a box, by id, so every device that holds the same records reads them alike. */
async function blocksIn(
  log: Readable,
  { concept, axes, cells: path, asOf }: Grid,
  box: Box,
  old: Old,
): Promise<{ parts: Part[]; blocks: Block[] }> {
  if (axes.length === 0 || box.length !== axes.length || box.some(([a, b]) => !(b > a)))
    throw new Error('a slice gives a low and a high end for each axis');
  if (!box.flat().every(Number.isSafeInteger)) throw new Error('an end is a whole number');
  const ranges = Object.fromEntries(
    axes.map((x, i): [string, Range] => {
      const [low, high] = box[i] as Box[number];
      return [x.path, [low - x.size + 1, high - 1]];
    }),
  );
  const sizes = axes.map((x) => x.size);
  const inBlock = stridesOf(sizes);
  const inBox = stridesOf(box.map(([a, b]) => b - a));
  const total = cellsOf(sizes);
  const held = await log.parts(
    [concept],
    asOf === undefined ? ranges : { ...ranges, '@stamp': [null, asOf] },
  );
  const parts = without(asOf === undefined ? held : held.map((p) => upTo(p, asOf)), old);
  const blocks: Block[] = [];
  for (const [tile, at] of rowsIn(parts)) {
    const start = axes.map((x) => tile.value(x.path, at));
    if (!start.every((x): x is number => Number.isSafeInteger(x))) continue;
    const lows = start.map((s, i) => Math.max(s, (box[i] as Box[number])[0]));
    const spans = start.map(
      (s, i) =>
        Math.min(s + (sizes[i] as number), (box[i] as Box[number])[1]) - (lows[i] as number),
    );
    if (spans.some((n) => n <= 0)) continue;
    const cells = tile.cells(path, at);
    if (cells?.length !== total) continue;
    blocks.push({
      id: tile.ids[at] as string,
      cells,
      runs: (found) => {
        const length = spans[spans.length - 1] as number;
        const outer = [...spans.slice(0, -1), 1];
        const source = placesOf(outer, inBlock);
        const target = placesOf(outer, inBox);
        const from = lows.reduce(
          (n, l, i) => n + (l - (start[i] as number)) * (inBlock[i] as number),
          0,
        );
        const to = lows.reduce(
          (n, l, i) => n + (l - (box[i] as Box[number])[0]) * (inBox[i] as number),
          0,
        );
        for (let i = 0; i < source.length; i++)
          found(from + (source[i] as number), to + (target[i] as number), length);
      },
    });
  }
  return { parts, blocks: blocks.sort((a, b) => (a.id < b.id ? -1 : 1)) };
}

async function sliceOf(
  log: Readable,
  grid: Grid,
  box: Box,
  old: Old,
): Promise<{ value: Slice; parts: Part[] }> {
  const { parts, blocks } = await blocksIn(log, grid, box, old);
  const shape = box.map(([a, b]) => b - a);
  const data = new Float64Array(cellsOf(shape)).fill(NaN);
  /** Which block gave each cell, from 1. */
  const from = new Int32Array(data.length);
  const disputed: number[] = [];
  const contested = new Map<string, readonly [string, string]>();
  blocks.forEach(({ id, cells, runs }, n) =>
    runs((source, target, length) => {
      for (let i = 0; i < length; i++) {
        const cell = cells[source + i] as number;
        const at = target + i;
        const other = from[at] as number;
        if (other === 0) {
          data[at] = cell;
          from[at] = n + 1;
        } else if (data[at] !== cell) {
          const first = (blocks[other - 1] as Block).id;
          contested.set(`${first}\n${id}`, [first, id]);
          disputed.push(at);
        }
      }
    }),
  );
  for (const at of disputed) data[at] = NaN;
  const missing = from.reduce((n, x) => n + (x === 0 ? 1 : 0), 0);
  return { value: { shape, data, missing, contested: [...contested.values()] }, parts };
}

/** The cells inside a box. Blocks outside it are not read. */
export function slice(log: Readable, grid: Grid & Now, box: Box): Promise<AsHeld<Slice>>;
export function slice(log: Readable, grid: Grid & AnyVersion, box: Box): Promise<Settled<Slice>>;
export function slice(log: Readable, grid: Grid, box: Box): Promise<Settled<Slice> | AsHeld<Slice>>;
export async function slice(
  log: Readable,
  grid: Grid,
  box: Box,
): Promise<Settled<Slice> | AsHeld<Slice>> {
  const { value, parts } = await sliceOf(log, grid, box, await oldOf(log, grid));
  return standing(grid, value, parts);
}

// Arithmetic on arrays in memory.

const dense = ({ shape, data }: Dense): void => {
  if (!shape.every((n) => Number.isSafeInteger(n) && n > 0) || cellsOf(shape) !== data.length)
    throw new Error('an array has one number for each cell of its shape');
};

/** A new array, each cell worked out from the cells at that place. An axis of length 1 is repeated. */
export function elementwise(f: (...cells: number[]) => number, ...given: Dense[]): Dense {
  given.forEach(dense);
  const rank = Math.max(0, ...given.map((x) => x.shape.length));
  const shapes = given.map((x) => [
    ...new Array<number>(rank - x.shape.length).fill(1),
    ...x.shape,
  ]);
  const shape = Array.from({ length: rank }, (_, i) =>
    Math.max(...shapes.map((s) => s[i] as number)),
  );
  if (shapes.some((s) => s.some((n, i) => n !== 1 && n !== shape[i])))
    throw new Error(`these shapes do not fit: ${given.map((x) => x.shape.join('x')).join(', ')}`);
  const places = shapes.map((s) => {
    const strides = stridesOf(s);
    return placesOf(
      shape,
      strides.map((n, i) => (s[i] === 1 ? 0 : n)),
    );
  });
  const data = new Float64Array(cellsOf(shape));
  const cells = new Array<number>(given.length);
  for (let i = 0; i < data.length; i++) {
    for (let g = 0; g < given.length; g++)
      cells[g] = (given[g] as Dense).data[(places[g] as Int32Array)[i] as number] as number;
    data[i] = f(...cells);
  }
  return { shape, data };
}

/** How numbers are joined: `plus` must not care for order, and `zero` changes nothing under it. */
export interface Ring {
  readonly zero: number;
  readonly plus: (a: number, b: number) => number;
  readonly times: (a: number, b: number) => number;
}
/** Ordinary arithmetic: products added up, as in multiplying matrices. */
export const SUM_PRODUCT: Ring = { zero: 0, plus: (a, b) => a + b, times: (a, b) => a * b };
/** Shortest paths: a path's steps are added up, and the shortest one is kept. */
export const MIN_SUM: Ring = { zero: Infinity, plus: Math.min, times: (a, b) => a + b };
/** The path whose narrowest step is widest. */
export const MAX_MIN: Ring = { zero: -Infinity, plus: Math.max, times: Math.min };

const axesOf = (axes: readonly number[], rank: number): void => {
  if (new Set(axes).size !== axes.length || !axes.every((a) => a >= 0 && a < rank && a % 1 === 0))
    throw new Error('an axis is named once, by its number from 0');
};

/** Joins all the cells along these axes, which the answer no longer has. */
export function reduced(
  x: Dense,
  axes: readonly number[],
  ring: Pick<Ring, 'zero' | 'plus'>,
): Dense {
  dense(x);
  axesOf(axes, x.shape.length);
  const shape = x.shape.filter((_, i) => !axes.includes(i));
  const strides = stridesOf(shape);
  const to = placesOf(
    x.shape,
    x.shape.map((_, i) =>
      axes.includes(i) ? 0 : (strides[i - axes.filter((a) => a < i).length] as number),
    ),
  );
  const data = new Float64Array(cellsOf(shape)).fill(ring.zero);
  for (let i = 0; i < to.length; i++) {
    const at = to[i] as number;
    data[at] = ring.plus(data[at] as number, x.data[i] as number);
  }
  return { shape, data };
}

/** The axes of `a` and of `b` that run together and are joined. `[[1, 0]]` multiplies two matrices. */
export type Pairs = readonly (readonly [ofA: number, ofB: number])[];

/** Lays an array out as a matrix with these axes as its rows and those as its columns. */
function matrix(x: Dense, rows: readonly number[], columns: readonly number[]): Float64Array {
  const strides = stridesOf(x.shape);
  const order = [...rows, ...columns];
  const places = placesOf(
    order.map((i) => x.shape[i] as number),
    order.map((i) => strides[i] as number),
  );
  return Float64Array.from(places, (p) => x.data[p] as number);
}

const others = (rank: number, taken: readonly number[]): number[] =>
  Array.from({ length: rank }, (_, i) => i).filter((i) => !taken.includes(i));

/** Contracts `a` with `b`, adding to what `into` holds. */
function joinInto(into: Float64Array, a: Dense, b: Dense, pairs: Pairs, ring: Ring): void {
  const [fromA, fromB] = [pairs.map((p) => p[0]), pairs.map((p) => p[1])];
  const left = matrix(a, others(a.shape.length, fromA), fromA);
  const right = matrix(b, fromB, others(b.shape.length, fromB));
  const shared = cellsOf(fromA.map((i) => a.shape[i] as number));
  const rows = left.length / shared;
  const columns = right.length / shared;
  const { plus, times } = ring;
  const usual = ring === SUM_PRODUCT;
  for (let i = 0; i < rows; i++)
    for (let k = 0; k < shared; k++) {
      const x = left[i * shared + k] as number;
      const to = i * columns;
      const from = k * columns;
      // Written out, the usual sum of products is several times faster than through two functions.
      if (usual)
        for (let j = 0; j < columns; j++)
          into[to + j] = (into[to + j] as number) + x * (right[from + j] as number);
      else
        for (let j = 0; j < columns; j++)
          into[to + j] = plus(into[to + j] as number, times(x, right[from + j] as number));
    }
}

function shapeOfJoin(a: readonly number[], b: readonly number[], pairs: Pairs): number[] {
  const [fromA, fromB] = [pairs.map((p) => p[0]), pairs.map((p) => p[1])];
  axesOf(fromA, a.length);
  axesOf(fromB, b.length);
  if (pairs.some(([i, j]) => a[i] !== b[j])) throw new Error('axes that run together are as long');
  return [
    ...others(a.length, fromA).map((i) => a[i] as number),
    ...others(b.length, fromB).map((i) => b[i] as number),
  ];
}

/**
 * Multiplies the cells of `a` and `b` that meet on the paired axes and adds up over those. The answer has the axes of `a`
 * that are left, then those of `b`. Another `ring` puts other operations in the place of the two.
 */
export function contracted(a: Dense, b: Dense, pairs: Pairs, ring: Ring = SUM_PRODUCT): Dense {
  dense(a);
  dense(b);
  const shape = shapeOfJoin(a.shape, b.shape, pairs);
  const data = new Float64Array(cellsOf(shape)).fill(ring.zero);
  joinInto(data, a, b, pairs, ring);
  return { shape, data };
}

// Arithmetic on arrays in the log, a share at a time.

/** Cells held in memory at once. */
const SHARE = 1 << 20;

/** Cuts a box along these axes until a share of it has few enough cells. */
function* shares(grid: Grid, box: Box, along: readonly number[], most: number): Generator<Box> {
  const spans = box.map(([a, b]) => b - a);
  for (;;) {
    const cuttable = along.filter((i) => (spans[i] as number) > (grid.axes[i]?.size ?? 1));
    if (cellsOf(spans) <= most || cuttable.length === 0) break;
    const i = cuttable.reduce((x, y) => ((spans[y] as number) > (spans[x] as number) ? y : x));
    // Whole blocks, so that few are read twice.
    const { size } = grid.axes[i] as Grid['axes'][number];
    spans[i] = Math.ceil((spans[i] as number) / 2 / size) * size;
  }
  const starts = box.map(([low]) => low);
  for (;;) {
    yield starts.map((s, i) => [s, Math.min(s + (spans[i] as number), (box[i] as Box[number])[1])]);
    let axis = box.length - 1;
    while (axis >= 0) {
      starts[axis] = (starts[axis] as number) + (spans[axis] as number);
      if ((starts[axis] as number) < (box[axis] as Box[number])[1]) break;
      starts[axis] = (box[axis] as Box[number])[0];
      axis--;
    }
    if (axis < 0) return;
  }
}

/** Unknown cells, with the pairs of records that disagree. */
type Gaps = Pick<Slice, 'missing' | 'contested'>;
const gapsOf = (all: readonly Gaps[]): Gaps => ({
  missing: all.reduce((n, x) => n + x.missing, 0),
  contested: [...new Map(all.flatMap((x) => x.contested).map((p) => [p.join('\n'), p])).values()],
});

/**
 * The sum along some axes of an array in the log, without holding all of it. As held, since a block
 * that arrives changes it. A sum that has an unknown cell in it is unknown.
 */
export async function sums(
  log: Readable,
  grid: Grid,
  box: Box,
  axes: readonly number[],
): Promise<AsHeld<Dense & Gaps>> {
  axesOf(axes, box.length);
  const kept = others(box.length, axes);
  const shape = kept.map((i) => (box[i] as Box[number])[1] - (box[i] as Box[number])[0]);
  const strides = stridesOf(shape);
  const data = new Float64Array(cellsOf(shape));
  const gaps: Gaps[] = [];
  const old = await oldOf(log, grid);
  for (const share of shares(grid, box, others(box.length, []), SHARE)) {
    const { value } = await sliceOf(log, grid, share, old);
    gaps.push(value);
    const part = reduced(value, axes, SUM_PRODUCT);
    const base = kept.reduce(
      (n, i, k) =>
        n + ((share[i] as Box[number])[0] - (box[i] as Box[number])[0]) * (strides[k] as number),
      0,
    );
    placesOf(part.shape, strides).forEach((p, i) => {
      data[base + p] = (data[base + p] as number) + (part.data[i] as number);
    });
  }
  return asHeld({ shape, data, ...gapsOf(gaps) }, await allOf(log, grid, old));
}

/** The least and the greatest number found. */
export interface Extremes {
  readonly least: number;
  readonly greatest: number;
}

/**
 * The least and the greatest of the cells in a box, `null` when there is none. Settled as bounds: a
 * later block only moves them apart. So both values of a cell that two records dispute count. Of the current
 * blocks they are as held, since a correction can bring them closer.
 */
export function extremes(
  log: Readable,
  grid: Grid & Now,
  box: Box,
): Promise<AsHeld<Extremes | null>>;
export function extremes(
  log: Readable,
  grid: Grid & AnyVersion,
  box: Box,
): Promise<Settled<Extremes | null>>;
export function extremes(
  log: Readable,
  grid: Grid,
  box: Box,
): Promise<Settled<Extremes | null> | AsHeld<Extremes | null>>;
export async function extremes(
  log: Readable,
  grid: Grid,
  box: Box,
): Promise<Settled<Extremes | null> | AsHeld<Extremes | null>> {
  const { parts, blocks } = await blocksIn(log, grid, box, await oldOf(log, grid));
  let [least, greatest] = [Infinity, -Infinity];
  for (const { cells, runs } of blocks)
    runs((source, _, length) => {
      for (let i = source; i < source + length; i++) {
        const cell = cells[i] as number;
        if (cell < least) least = cell;
        if (cell > greatest) greatest = cell;
      }
    });
  return standing(grid, least > greatest ? null : { least, greatest }, parts);
}

/** An array in the log, or the part of it to use. */
export interface Placed {
  readonly grid: Grid;
  readonly box: Box;
}

/**
 * Contracts two arrays in the log, reading a share of the paired axes at a time, as `contracted` does in memory. The
 * answer itself has to fit in memory. A cell that needs an unknown one is unknown.
 */
export async function product(
  log: Readable,
  a: Placed,
  b: Placed,
  pairs: Pairs,
  ring: Ring = SUM_PRODUCT,
): Promise<AsHeld<Dense & Gaps>> {
  const spans = ({ box }: Placed): number[] => box.map(([low, high]) => high - low);
  const shape = shapeOfJoin(spans(a), spans(b), pairs);
  const data = new Float64Array(cellsOf(shape)).fill(ring.zero);
  const gaps: Gaps[] = [];
  const along = pairs.map((p) => p[0]);
  const [oldA, oldB] = [await oldOf(log, a.grid), await oldOf(log, b.grid)];
  for (const share of shares(a.grid, a.box, along, SHARE)) {
    // The same stretch of the paired axes in `b`.
    const box = b.box.map((whole, j): Box[number] => {
      const i = pairs.find((p) => p[1] === j)?.[0];
      if (i === undefined) return whole;
      const by = whole[0] - (a.box[i] as Box[number])[0];
      const [low, high] = share[i] as Box[number];
      return [low + by, high + by];
    });
    const [x, y] = [await sliceOf(log, a.grid, share, oldA), await sliceOf(log, b.grid, box, oldB)];
    gaps.push(x.value, y.value);
    joinInto(data, x.value, y.value, pairs, ring);
  }
  const read = [...(await allOf(log, a.grid, oldA)), ...(await allOf(log, b.grid, oldB))];
  return asHeld({ shape, data, ...gapsOf(gaps) }, together(read));
}
