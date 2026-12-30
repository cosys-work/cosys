import { mulberry32, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { Log } from '../../src/kernel/log.ts';
import {
  contracted,
  elementwise,
  extremes,
  MAX_MIN,
  MIN_SUM,
  product,
  reduced,
  slice,
  sums,
  type Dense,
  type Grid,
} from '../../src/user/arrays.ts';

const r = mulberry32(11);
const some = (shape: readonly number[], top = 9): Dense => ({
  shape,
  data: Float64Array.from({ length: shape.reduce((n, s) => n * s, 1) }, () =>
    Math.floor(r() * top),
  ),
});
const cell = ({ shape, data }: Dense, at: readonly number[]): number =>
  data[at.reduce((n, x, i) => n * (shape[i] as number) + x, 0)] as number;
const every = (shape: readonly number[]): number[][] =>
  shape.reduce<number[][]>(
    (all, n) => all.flatMap((at) => Array.from({ length: n }, (_, i) => [...at, i])),
    [[]],
  );

const grid = (concept: string, sizes: readonly number[]): Grid => ({
  concept,
  axes: sizes.map((size, i) => ({ path: `at${i}`, size })),
  cells: 'v',
});
let n = 0;
const block = (g: Grid, start: readonly number[], v: readonly number[]): Rec => ({
  id: `b${n++}`,
  concept: g.concept,
  author: 'ana',
  stamp: 0,
  entity: 'e',
  refs: [],
  body: { ...Object.fromEntries(start.map((s, i) => [`at${i}`, s])), v },
});
/** An array as records, its blocks filled up with zeros where it ends. */
const blocksOf = (g: Grid, x: Dense): Rec[] => {
  const sizes = g.axes.map((a) => a.size);
  const counts = x.shape.map((s, i) => Math.ceil(s / (sizes[i] as number)));
  const inside = every(sizes);
  return every(counts).map((b) => {
    const start = b.map((k, i) => k * (sizes[i] as number));
    return block(
      g,
      start,
      inside.map((at) => {
        const place = at.map((k, i) => k + (start[i] as number));
        return place.every((p, i) => p < (x.shape[i] as number)) ? cell(x, place) : 0;
      }),
    );
  });
};
const logOf = async (records: readonly Rec[]): Promise<Log> => {
  const log = new Log({ engine: memoryEngine(), door: () => null });
  for (let i = 0; i < records.length; i += 50) await log.append(records.slice(i, i + 50));
  return log;
};
const boxOf = (x: Dense) => x.shape.map((s) => [0, s] as const);

describe('arithmetic on arrays', () => {
  it('works cell by cell, and repeats an axis of length 1', () => {
    const [a, b, c] = [some([2, 3, 4]), some([3, 1]), some([1])];
    const got = elementwise((x, y, z) => x * 10 + y - z, a, b, c);
    expect(got.shape).toEqual([2, 3, 4]);
    for (const at of every([2, 3, 4]))
      expect(cell(got, at)).toBe(cell(a, at) * 10 + cell(b, [at[1] as number, 0]) - cell(c, [0]));
    expect(() => elementwise((x) => x, a, some([5]))).toThrow('do not fit');
  });

  it('joins along axes, and contracts, as the sums written out do', () => {
    const x = some([2, 3, 4]);
    const over = reduced(x, [0, 2], { zero: -Infinity, plus: Math.max });
    expect([...over.data]).toEqual(
      [0, 1, 2].map((j) => Math.max(...every([2, 4]).map(([i = 0, k = 0]) => cell(x, [i, j, k])))),
    );
    expect(reduced(x, [], MIN_SUM)).toEqual(x);
    const y = some([4, 5, 2]);
    const got = contracted(x, y, [
      [2, 0],
      [0, 2],
    ]);
    expect(got.shape).toEqual([3, 5]);
    for (const [j = 0, m = 0] of every([3, 5]))
      expect(cell(got, [j, m])).toBe(
        every([2, 4]).reduce((t, [i = 0, k = 0]) => t + cell(x, [i, j, k]) * cell(y, [k, m, i]), 0),
      );
    expect(contracted(some([2]), some([3]), []).shape).toEqual([2, 3]);
    expect(() => contracted(x, y, [[0, 0]])).toThrow('as long');
    expect(() => reduced(x, [3], MIN_SUM)).toThrow('axis');
  });

  it('finds shortest and widest paths with other operations', () => {
    const no = Infinity;
    const roads = { shape: [3, 3], data: Float64Array.from([0, 4, 9, no, 0, 3, no, no, 0]) };
    expect(cell(contracted(roads, roads, [[1, 0]], MIN_SUM), [0, 2])).toBe(7);
    const pipes = { shape: [3, 3], data: Float64Array.from([9, 4, 1, 0, 9, 3, 0, 0, 9]) };
    expect(cell(contracted(pipes, pipes, [[1, 0]], MAX_MIN), [0, 2])).toBe(3);
  });

  it('gives the same from the log, a share at a time, as from memory', async () => {
    // Over a million cells each, so none is read whole.
    const [a, b] = [some([40, 27_000]), some([27_000, 41])];
    const [ga, gb] = [grid('a@1', [20, 900]), grid('b@1', [1000, 41])];
    const log = await logOf([...blocksOf(ga, a), ...blocksOf(gb, b)]);
    const pa = { grid: ga, box: boxOf(a) };
    const pb = { grid: gb, box: boxOf(b) };
    const whole = await product(log, pa, pb, [[1, 0]]);
    expect(whole).toMatchObject({ standing: 'as-held', cut: { size: 87 }, value: { missing: 0 } });
    expect(whole.value.data).toEqual(contracted(a, b, [[1, 0]]).data);
    const down = await sums(log, ga, pa.box, [1]);
    expect(down.value.data).toEqual(reduced(a, [1], { zero: 0, plus: (x, y) => x + y }).data);
    const across = await sums(log, ga, pa.box, [0]);
    expect(across.value.data).toEqual(reduced(a, [0], { zero: 0, plus: (x, y) => x + y }).data);
    expect((await sums(log, ga, pa.box, [0, 1])).value.shape).toEqual([]);
    // A part of each, off the edges of the blocks.
    const [pi, pj] = [
      {
        grid: ga,
        box: [
          [3, 30],
          [17, 1717],
        ] as const,
      },
      {
        grid: gb,
        box: [
          [100, 1800],
          [2, 9],
        ] as const,
      },
    ];
    const cut = await product(log, pi, pj, [[1, 0]], MIN_SUM);
    const [x, y] = [(await slice(log, ga, pi.box)).value, (await slice(log, gb, pj.box)).value];
    expect(cut.value.data).toEqual(contracted(x, y, [[1, 0]], MIN_SUM).data);
  });

  it('leaves unknown what needs an unknown cell, and only widens its bounds', async () => {
    const g = grid('a@1', [2, 2]);
    const box = [
      [0, 2],
      [0, 4],
    ] as const;
    const log = await logOf([block(g, [0, 0], [1, 2, 3, 4])]);
    const row = async () => [...(await sums(log, g, box, [0])).value.data];
    expect(await row()).toEqual([4, 6, NaN, NaN]);
    expect((await sums(log, g, box, [0])).value.missing).toBe(4);
    expect((await extremes(log, g, box)).value).toEqual({ least: 1, greatest: 4 });
    expect(
      (
        await extremes(log, g, [
          [50, 51],
          [0, 1],
        ])
      ).value,
    ).toBeNull();
    await log.append([block(g, [0, 2], [5, 6, 7, 8])]);
    expect(await row()).toEqual([4, 6, 12, 14]);
    // Two records now dispute a cell: a sum with it is unknown, and the bounds count both.
    await log.append([block(g, [0, 2], [5, 6, 7, 80])]);
    expect(await row()).toEqual([4, 6, 12, NaN]);
    expect((await sums(log, g, box, [1])).value.contested).toHaveLength(1);
    expect(await extremes(log, g, box)).toMatchObject({
      standing: 'settled',
      value: { least: 1, greatest: 80 },
    });
  });
});
