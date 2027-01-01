import { generateSigningKey } from '@cosys/crypto';
import { mulberry32, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { Log } from '../../src/kernel/log.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';
import { anything } from '../../src/testing.ts';
import { contracted, extremes, MIN_SUM, slice, sums, type Dense, type Grid } from '../../src/user/arrays.ts';
import { LogGraph, memoryGraph } from '../../src/user/graph.ts';
import {
  paths,
  REACHED,
  ROUTE,
  SHORTEST,
  TOTAL,
  WHY,
  WIDEST,
  type Links,
  type PathQuery,
} from '../../src/user/paths.ts';
import { sparse } from '../../src/user/sparse.ts';
import type { Table } from '../../src/user/table.ts';
import { rowsOf } from '../../src/user/views.ts';

const door = (): null => null;
const road = (id: string, a: string, b: string, km?: unknown, more: Partial<Rec> = {}): Rec => ({
  id,
  concept: 'road@1',
  author: 'ana',
  stamp: 1,
  entity: 'map',
  refs: [
    { role: 'a', target: a },
    { role: 'b', target: b },
  ],
  body: km === undefined ? {} : { km: km as number },
  ...more,
});
const logOf = async (records: readonly Rec[], by = 50): Promise<Log> => {
  const log = new Log({ engine: memoryEngine(), door });
  for (let i = 0; i < records.length; i += by) await log.append(records.slice(i, i + by));
  return log;
};
const AB: Links = { concept: 'road@1', from: '@ref.a', to: '@ref.b', weight: 'km' };
const BA: Links = { ...AB, from: '@ref.b', to: '@ref.a' };
const ask = async <T>(log: Log, q: PathQuery<T>) =>
  Object.fromEntries((await paths(log, q)).value) as Record<string, T>;

describe('links read as a sparse array', () => {
  const ROADS = [
    road('r1', 'x', 'y', 4),
    road('r2', 'y', 'z', 3),
    road('r3', 'x', 'z', 9),
    road('r4', 'z', 'w', 2),
    road('r5', 'z', 'x', 1),
    road('r6', 'far', 'away', 1),
    road('r7', 'x', 'lost'),
  ];

  it('answer different questions by what a path is worth', async () => {
    const log = await logOf(ROADS, 2);
    const from = 'x';
    expect(await ask(log, { from, along: AB, worth: SHORTEST })).toEqual({
      x: 0,
      y: 4,
      z: 7,
      w: 9,
    });
    expect(await ask(log, { from, along: AB, worth: WIDEST })).toEqual({
      x: Infinity,
      y: 4,
      z: 9,
      w: 2,
    });
    // Without a weight, a road whose length nobody gave is one too.
    const { weight: _, ...plain } = AB;
    expect(await ask(log, { from, along: plain, worth: REACHED })).toEqual({
      x: true,
      y: true,
      z: true,
      w: true,
      lost: true,
    });
    expect((await ask(log, { from, along: AB, worth: ROUTE }))['w']).toEqual({
      length: 9,
      records: ['r1', 'r2', 'r4'],
    });
    expect(await ask(log, { from, along: AB, worth: WHY, to: ['w', 'far'] })).toEqual({
      w: [
        ['r3', 'r4'],
        ['r1', 'r2', 'r4'],
      ],
    });
    // Both ways, from two places, and no further than one link.
    expect(await ask(log, { from: ['w', 'y'], along: [AB, BA], worth: SHORTEST, most: 1 })).toEqual(
      { w: 0, y: 0, z: 2, x: 4 },
    );
    expect(await ask(log, { from: [], along: AB, worth: SHORTEST })).toEqual({});
  });

  it('count paths, and refuse those that go round for ever', async () => {
    const down = [road('1', 'a', 'b', 2), road('2', 'a', 'c', 3), road('3', 'b', 'd', 5)];
    const log = await logOf([...down, road('4', 'c', 'd', 7), road('5', 'd', 'e', 1)]);
    const { weight: _, ...plain } = AB;
    expect((await ask(log, { from: 'a', along: plain, worth: TOTAL }))['e']).toBe(2);
    expect((await ask(log, { from: 'a', along: AB, worth: TOTAL }))['e']).toBe(2 * 5 + 3 * 7);
    // A record that names another twice, each time in another role, is one link to it.
    const twice = await logOf([road('0', 'a', 'a')]);
    const along: Links = { concept: 'road@1', from: '@id', to: '@ref' };
    expect(await ask(twice, { from: '0', along, worth: TOTAL })).toEqual({ 0: 1, a: 1 });
    await log.append([road('6', 'd', 'a', -11)]);
    for (const worth of [TOTAL, SHORTEST])
      await expect(paths(log, { from: 'a', along: AB, worth })).rejects.toThrow('goes round');
    // With an end to it, each turn counts.
    const once = [road('7', 'p', 'q', 1), road('8', 'q', 'p', 1)];
    const round = await logOf(once);
    expect(await ask(round, { from: 'p', along: AB, worth: TOTAL, most: 4 })).toEqual({
      p: 3,
      q: 2,
    });
  });

  it('agree with every path written out, on random links', async () => {
    const r = mulberry32(77);
    const places = ['a', 'b', 'c', 'd', 'e', 'f'];
    const pick = () => places[Math.floor(r() * places.length)] as string;
    for (let run = 0; run < 60; run++) {
      const all = Array.from({ length: 9 }, (_, i) =>
        road(`l${i}`, pick(), pick(), Math.floor(r() * 5)),
      );
      const log = await logOf(all, 4);
      type Path = { to: string; km: number[]; ids: string[] };
      const found: Path[] = [];
      const go = (p: Path, seen: readonly string[]): void => {
        found.push(p);
        for (const x of all) {
          const [a, b] = x.refs.map((y) => y.target) as [string, string];
          if (a !== p.to || seen.includes(b)) continue;
          const { km } = x.body as { km: number };
          go({ to: b, km: [...p.km, km], ids: [...p.ids, x.id] }, [...seen, b]);
        }
      };
      go({ to: 'a', km: [], ids: [] }, ['a']);
      const by = <T>(of: (paths: Path[]) => T): Record<string, T> =>
        Object.fromEntries(
          [...new Set(found.map((p) => p.to))].map((to) => [
            to,
            of(found.filter((p) => p.to === to)),
          ]),
        );
      const long = (p: Path) => p.km.reduce((a, b) => a + b, 0);
      const q = { from: 'a', along: AB };
      expect(await ask(log, { ...q, worth: SHORTEST })).toEqual(
        by((ps) => Math.min(...ps.map(long))),
      );
      expect(await ask(log, { ...q, worth: WIDEST })).toEqual(
        by((ps) => Math.max(...ps.map((p) => Math.min(...p.km)))),
      );
      expect(await ask(log, { ...q, worth: ROUTE })).toEqual(
        by((ps) => {
          const [first] = [...ps].sort(
            (a, b) =>
              long(a) - long(b) ||
              a.ids.length - b.ids.length ||
              (a.ids.join() < b.ids.join() ? -1 : 1),
          ) as [Path];
          return { length: long(first), records: first.ids };
        }),
      );
      const why = by((ps) => {
        const sets = ps.map((p) => new Set(p.ids));
        const small = sets.filter(
          (x) => !sets.some((y) => y.size < x.size && [...y].every((i) => x.has(i))),
        );
        return [...new Set(small.map((x) => [...x].sort().join()))].sort();
      });
      const mine = await ask(log, { ...q, worth: WHY });
      expect(
        Object.fromEntries(
          Object.entries(mine).map(([to, x]) => [to, x.map((y) => y.join()).sort()]),
        ),
      ).toEqual(why);
    }
  });

  it('are the links of the graph, and stay after a redaction, which takes their weights', async () => {
    const log = await SealedLog.open({
      engine: memoryEngine(),
      vault: memoryVault(),
      signer: signerOf(generateSigningKey()),
      content: anything,
      door,
    });
    const add = async (a: string[], km = 1) =>
      (
        (await log.append([
          {
            concept: 'step@1',
            stamp: 1,
            entity: 'e',
            refs: a.map((target) => ({ role: 'after', target })),
            body: { km },
          },
        ])) as [string]
      )[0];
    const first = await add([]);
    const [b, c] = [await add([first], 5), await add([first], 7)];
    const last = await add([b, c], 1);
    await log.redact([b], { stamp: 2 });
    const back: Links = { concept: 'step@1', from: '@id', to: '@ref' };
    const plain = await paths(log, { from: last, along: back, worth: REACHED });
    expect(plain).toMatchObject({ standing: 'settled', redacted: [] });
    const graph = new LogGraph({ log, graph: memoryGraph() });
    const { value } = await graph.reach({ ids: [last], way: 'out' });
    expect([...plain.value.keys()].sort()).toEqual([last, ...value].sort());
    const far = await paths(log, { from: last, along: { ...back, weight: 'km' }, worth: SHORTEST });
    expect(far.redacted).toEqual([b]);
    expect(far.value.get(first)).toBe(8);
  });

  it('are as held when a correction can take one back, or a later one change the answer', async () => {
    const log = await logOf([
      ...ROADS,
      road('r8', 'x', 'z', 1, {
        stamp: 5,
        refs: [...road('', 'x', 'z').refs, { role: 'supersedes', target: 'r1' }],
      }),
    ]);
    const q = { from: 'x', along: AB, worth: SHORTEST };
    const { standing, value } = await paths(log, { ...q, current: true });
    expect([standing, value.get('y'), value.get('z')]).toEqual(['as-held', undefined, 1]);
    expect((await paths(log, { ...q, current: true, asOf: 4 })).value.get('y')).toBe(4);
    expect((await paths(log, { ...q, current: true, asOf: 5 })).value.get('y')).toBeUndefined();
    expect((await paths(log, { ...q, asOf: 4 })).value.get('z')).toBe(7);
    expect((await paths(log, q)).standing).toBe('settled');
    for (const worth of [ROUTE, WHY, TOTAL])
      expect(
        (await paths(log, { from: 'far', along: AB, worth: worth as typeof ROUTE })).standing,
      ).toBe('as-held');
  });

  it('refuse to list more ways than anyone can read', async () => {
    const roads = Array.from({ length: 11 }, (_, i) => [
      road(`p${i}`, `n${i}`, `n${i + 1}`),
      road(`q${i}`, `n${i}`, `n${i + 1}`),
    ]).flat();
    const { weight: _, ...plain } = AB;
    const q = { from: 'n0', along: plain, worth: WHY };
    const log = await logOf(roads);
    await expect(paths(log, q)).rejects.toThrow('more than 1000 ways');
    expect((await ask(log, { ...q, most: 9 }))['n9']).toHaveLength(512);
  });
});

describe('a sparse block', () => {
  const GRID: Grid = {
    concept: 'net@1',
    axes: [
      { path: 'y', size: 3 },
      { path: 'x', size: 4 },
    ],
    cells: 'v',
  };
  const net = (id: string, y: number, x: number, v: unknown): Rec => ({
    ...road(id, '', ''),
    concept: 'net@1',
    refs: [],
    body: { y, x, v } as Rec['body'],
  });
  const CELLS: Table = {
    concept: 'net@1',
    each: { kind: 'cells', axes: GRID.axes, cells: 'v' },
    columns: {
      y: { path: '@at.y', type: 'int' },
      x: { path: '@at.x', type: 'int' },
      v: { path: '@value', type: 'real' },
    },
  };
  const r = mulberry32(5);
  const few = (rest: number): Dense => ({
    shape: [3, 4],
    data: Float64Array.from({ length: 12 }, () => (r() < 0.3 ? 1 + Math.floor(r() * 8) : rest)),
  });
  const read = async (log: Log) =>
    (await log.parts(['net@1'])).flatMap((p) =>
      rowsOf(p, Object.values(CELLS.columns), CELLS.each),
    );

  it('answers as the whole list of its cells does', async () => {
    const all = [0, 3].flatMap((y) => [0, 4].map((x) => [y, x, few(0)] as const));
    const whole = await logOf(all.map(([y, x, d]) => net(`${y}${x}`, y, x, [...d.data])));
    const some = await logOf(all.map(([y, x, d]) => net(`${y}${x}`, y, x, sparse(d, 0))));
    for (const box of [
      [
        [0, 6],
        [0, 8],
      ],
      [
        [2, 5],
        [3, 9],
      ],
    ] as const) {
      expect(await slice(some, GRID, box)).toEqual(await slice(whole, GRID, box));
      expect(await extremes(some, GRID, box)).toEqual(await extremes(whole, GRID, box));
      expect(await sums(some, GRID, box, [1])).toEqual(await sums(whole, GRID, box, [1]));
    }
    expect(await read(some)).toEqual(await read(whole));
  });

  it('says nothing of the cells it does not list, unless it says what they are', async () => {
    const x: Dense = { shape: [3, 4], data: new Float64Array(12).fill(NaN) };
    x.data[1] = 5;
    x.data[6] = 0;
    expect(sparse(x)).toEqual({ at: [1, 6], v: [5, 0] });
    expect(() => sparse(x, 0)).toThrow('not known');
    const log = await logOf([net('a', 0, 0, sparse(x))]);
    const box = [
      [0, 3],
      [0, 4],
    ] as const;
    expect((await slice(log, GRID, box)).value).toMatchObject({ data: x.data, missing: 10 });
    expect(await read(log)).toEqual([
      [0, 1, 5],
      [1, 2, 0],
    ]);
    // One with none at all says that every cell is the rest, and disputes the other.
    await log.append([net('b', 0, 0, { at: [], v: [], rest: 0 })]);
    const { value } = await slice(log, GRID, box);
    expect([value.missing, value.contested, value.data[1], value.data[2]]).toEqual([
      0,
      [['a', 'b']],
      NaN,
      0,
    ]);
    // A cell that lies left of the box is not in it.
    const left = await logOf([net('l', 0, 0, { at: [4, 6], v: [9, 8] })]);
    const right = [box[0], [2, 4]] as const;
    expect((await slice(left, GRID, right)).value).toMatchObject({ missing: 5 });
    // What is no block is passed over.
    for (const v of [
      { at: [1], v: [1, 2] },
      { at: [2, 1], v: [1, 2] },
      { at: [1, 1], v: [1, 2] },
      { at: [12], v: [1] },
      { at: [-1], v: [1] },
      { at: [0.5], v: [1] },
      { at: [1], v: [1], rest: 'none' },
    ]) {
      const none = await logOf([net('c', 0, 0, v)]);
      expect((await slice(none, GRID, box)).value.missing).toBe(12);
      expect(await read(none)).toEqual([]);
    }
  });

  it('can be of an array larger than any memory, whose cells are links', async () => {
    const size = 1 << 26;
    const net3 = { ...GRID, axes: GRID.axes.map((x) => ({ ...x, size })) };
    const at = (y: number, x: number) => y * size + x;
    // A step from 5 to 60 million, on to 7, and back.
    const v = { at: [at(5, 6e7), at(7, 5), at(6e7, 7)], v: [2, 1, 4] };
    const log = await logOf([net('big', 0, 0, v)]);
    const near = [
      [6e7, 6e7 + 2],
      [6, 9],
    ] as const;
    expect([...(await slice(log, net3, near)).value.data]).toEqual([NaN, 4, NaN, NaN, NaN, NaN]);
    const along: Links = {
      concept: 'net@1',
      each: { kind: 'cells', axes: net3.axes, cells: 'v' },
      from: '@at.y',
      to: '@at.x',
      weight: '@value',
    };
    expect(await ask(log, { from: '5', along, worth: SHORTEST })).toEqual({
      5: 0,
      60000000: 2,
      7: 6,
    });
    const all = await logOf([net('all', 0, 0, { ...v, rest: 0 })]);
    await expect(paths(all, { from: '5', along, worth: SHORTEST })).rejects.toThrow('too many');
  });

  it('is contracted link by link as the array is all at once', async () => {
    const x: Dense = {
      shape: [4, 4],
      data: Float64Array.from({ length: 16 }, () =>
        r() < 0.6 ? Infinity : 1 + Math.floor(r() * 9),
      ),
    };
    const known = { shape: x.shape, data: x.data.map((c) => (c === Infinity ? NaN : c)) };
    const axes = GRID.axes.map((a) => ({ ...a, size: 4 }));
    const log = await logOf([net('m', 0, 0, sparse(known))]);
    const start: Dense = { shape: [1, 4], data: Float64Array.of(0, Infinity, Infinity, Infinity) };
    let far = start;
    const along: Links = {
      concept: 'net@1',
      each: { kind: 'cells', axes, cells: 'v' },
      from: '@at.y',
      to: '@at.x',
      weight: '@value',
    };
    for (let most = 1; most < 5; most++) {
      const step = contracted(far, x, [[1, 0]], MIN_SUM);
      far = { shape: [1, 4], data: far.data.map((c, i) => Math.min(c, step.data[i] as number)) };
      const mine = await ask(log, { from: '0', along, worth: SHORTEST, most });
      expect([0, 1, 2, 3].map((i) => mine[i] ?? Infinity)).toEqual([...far.data]);
    }
  });
});
