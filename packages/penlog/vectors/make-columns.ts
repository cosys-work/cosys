/**
 * Writes `columns.json`: records, and what the readers of series, vectors, arrays and views give of them
 *. The Rust crate has to give the same, to the last digit.
 *
 *     npx tsx packages/penlog/vectors/make-columns.ts
 */

import { writeFileSync } from 'node:fs';

import { mulberry32, type Rec } from '@cosys/meta';

import { memoryEngine } from '../src/kernel/engine.ts';
import { Log } from '../src/kernel/log.ts';
import { extremes, slice, type Box, type Grid } from '../src/user/arrays.ts';
import type { SparseBlock } from '../src/user/sparse.ts';
import {
  buckets,
  latest,
  points,
  windows,
  type Points,
  type WindowQuery,
} from '../src/user/series.ts';
import type { Table } from '../src/user/table.ts';
import { nearest, within, type VectorQuery } from '../src/user/vectors.ts';
import { withViews } from '../src/user/views.ts';

const r = mulberry32(75);
const some = <T>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i));
const records: Rec[] = [];
function put(
  id: string,
  concept: string,
  stamp: number,
  entity: string,
  body: unknown,
  supersedes: readonly string[] = [],
): void {
  const refs = supersedes.map((target) => ({ role: 'supersedes', target }));
  records.push({ id, concept, author: 'ana', stamp, entity, refs, body: body as Rec['body'] });
}

for (const [n, entity] of ['b', 'a', 'é'].entries()) {
  // Single numbers, stretches of any length, one step with a fraction, and what is no number.
  for (let i = 0; i < 12; i++) put(`${n}s${i}`, 'level@1', i * 7 + n, entity, { v: r() * 10 - 5 });
  for (let i = 0; i < 5; i++)
    put(`${n}t${i}`, 'level@1', 100 + i * 40 + n, entity, {
      v: some(1 + Math.floor(r() * 20), () => Math.round(r() * 1000) / 8),
      step: i === 3 ? 0.75 : 2,
      unit: i % 2 ? 'm' : null,
    });
  put(`${n}u`, 'level@1', 50, entity, { v: 'none', step: 1 });
  put(`${n}w`, 'level@1', 51, entity, { v: [1, null, 3], step: 1 });
  put(`${n}x`, 'level@1', 52, entity, { v: [1, 2, 3] });
  put(`${n}y`, 'level@1', 53, entity, { v: [1, 2, 3], step: 0 });
}
// Two at one time, and a correction that is stamped later.
put('p1', 'level@1', 7, 'a', { v: 3 });
put('p0', 'level@1', 7, 'a', { v: 4 });
put('z1', 'level@1', 400, 'b', { v: 1 });
put('z0', 'level@1', 400, 'b', { v: 2 });
put('q', 'level@1', 300, 'a', { v: 9, step: 1 }, ['1t2', '1s3']);

for (let i = 0; i < 60; i++)
  put(`v${i}`, 'place@1', i, i % 3 ? 'x' : 'y', {
    in: { v: i === 7 ? some(10, () => 0) : some(10, () => Math.fround(r() * 2 - 1)) },
  });
put('v-long', 'place@1', 60, 'x', { in: { v: some(11, () => 0.5) } });
put('v-new', 'place@1', 61, 'x', { in: { v: some(10, (i) => i / 3) } }, ['v5']);

const at = (
  id: string,
  y: number,
  x: number,
  v: number[] | SparseBlock,
  over: string[] = [],
): void => put(id, 'heat@1', records.length, 'plate', { y, x, v }, over);
at(
  'h1',
  0,
  0,
  some(6, (i) => i),
);
at(
  'h2',
  0,
  3,
  some(6, (i) => i / 2),
);
at(
  'h3',
  2,
  0,
  some(6, (i) => -i),
);
// Beside the grid, so it overlaps two, and agrees with one of them in one cell.
at('h4', 1, 2, [5, 0, 7, -2, 9, 10]);
at(
  'h5',
  0,
  0,
  some(6, () => 1.5),
  ['h1'],
);
at('h0', 2, 3, [1, 2, 3, 4, 5, 6]);
at('h6', 0, 0, [1, 2]);
at(
  'h7',
  0.5,
  0,
  some(6, () => 1),
);
// Few of their cells, or all of them by what the rest is, and two that are no blocks.
at('f1', 2, 3, { at: [1, 4], v: [2.5, -1] });
at('f2', 2, 2, { at: [0], v: [-2], rest: 0 });
at('f3', 4, 0, { at: [], v: [], rest: 3 });
at('f4', 4, 3, { at: [], v: [] });
at('f5', 4, 3, { at: [2, 1], v: [1, 1] });
at('f6', 4, 3, { at: [6], v: [1] });

const level = { concept: 'level@1', path: 'v', step: 'step' } as const;
const series: (Points & Partial<WindowQuery>)[] = [
  level,
  { concept: 'level@1', path: 'v' },
  { ...level, step: 3 },
  { ...level, from: 90, to: 141.5 },
  { ...level, entity: 'a', current: true },
  { ...level, asOf: 200 },
  { ...level, asOf: 200, current: true, from: 20 },
  { ...level, path: 'step' },
  { ...level, path: 'other' },
];
const grid: Grid = {
  concept: 'heat@1',
  axes: [
    { path: 'y', size: 2 },
    { path: 'x', size: 3 },
  ],
  cells: 'v',
};
const boxes: Box[] = [
  [
    [2, 6],
    [1, 7],
  ],
  [
    [0, 4],
    [0, 6],
  ],
  [
    [1, 3],
    [1, 5],
  ],
  [
    [-1, 1],
    [-2, 2],
  ],
  [
    [9, 10],
    [0, 1],
  ],
];
const near = { concept: 'place@1', path: 'in.v', to: some(10, (i) => (i - 4) / 7) };
const vectors: VectorQuery[] = [
  near,
  { ...near, metric: 'cosine' },
  { ...near, metric: 'dot' },
  { ...near, current: true },
  { ...near, entity: 'y', from: 10, until: 40 },
  { ...near, to: [1, 2] },
];
const views: Record<string, Table> = {
  'level-point@1': {
    concept: 'level@1',
    each: { kind: 'points', path: 'v', step: 'step' },
    columns: {
      time: { path: '@at', type: 'int' },
      real_time: { path: '@at', type: 'real' },
      level: { path: '@value', type: 'real' },
      place: { path: '@place', type: 'int' },
      unit: { path: 'unit', type: 'text' },
      over: { path: '@ref.supersedes', type: 'text' },
    },
  },
  'heat-cell@1': {
    concept: 'heat@1',
    each: { kind: 'cells', axes: grid.axes, cells: 'v' },
    columns: {
      y: { path: '@at.y', type: 'int' },
      x: { path: '@at.x', type: 'int' },
      heat: { path: '@value', type: 'real' },
      block: { path: '@id', type: 'text' },
    },
  },
  'level-link@1': {
    concept: 'level@1',
    each: { kind: 'links' },
    columns: { role: { path: '@role', type: 'text' }, to: { path: '@target', type: 'text' } },
  },
  'level-row@1': {
    concept: 'level@1',
    columns: {
      v: { path: 'v', type: 'text' },
      whole: { path: 'v', type: 'int' },
      stamp: { path: '@stamp', type: 'int' },
      who: { path: '@entity', type: 'text' },
      flag: { path: 'v', type: 'bool' },
    },
  },
  'place-row@1': { concept: 'place@1', columns: { all: { path: 'in', type: 'text' } } },
};

async function main(): Promise<void> {
  const log = new Log({ engine: memoryEngine(), door: () => null });
  await log.append(records);
  const out = {
    about:
      'Records, and what the readers of PenLog give of them, for every implementation.',
    records,
    series: [] as unknown[],
    slices: [] as unknown[],
    vectors: [] as unknown[],
    views,
    rows: {} as Record<string, unknown>,
  };
  for (const q of series) {
    const w = { ...q, every: 24, offset: 5, percentiles: [1, 50, 90, 100] };
    out.series.push({
      q,
      // These two read every version here, and Rust also reads the current one.
      ...(q.current === undefined &&
        q.asOf === undefined && {
          points: (await points(log, q)).value,
          buckets: (await buckets(log, w)).value,
        }),
      windows: (await windows(log, w)).value,
      latest: (await latest(log, q)).value,
    });
  }
  for (const box of boxes)
    for (const current of [false, true]) {
      const { shape, data, missing, contested } = (await slice(log, { ...grid, current }, box))
        .value;
      const ends = (await extremes(log, { ...grid, current }, box)).value;
      // JSON has no NaN, and writes null for it.
      out.slices.push({ box, current, shape, data: [...data], missing, contested, ends });
    }
  for (const q of vectors)
    out.vectors.push({
      q,
      nearest: (await nearest(log, { ...q, k: 7 })).value,
      within: (await within(log, { ...q, distance: 1.4 })).value,
    });
  const store = withViews(log, views);
  for (const name of Object.keys(views)) out.rows[name] = await store.scan({ concepts: [name] });
  writeFileSync(new URL('columns.json', import.meta.url), `${JSON.stringify(out)}\n`);
}
await main();
