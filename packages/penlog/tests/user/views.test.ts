import { sha256Hex } from '@cosys/crypto';
import type { Rec } from '@cosys/meta';
import { defineSchema, Engine, syntaxOf, type Access } from '@cosys/prismql';
import { describe, expect, it } from 'vitest';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { Log } from '../../src/kernel/log.ts';
import type { Table } from '../../src/user/table.ts';
import { rowsOf, withViews } from '../../src/user/views.ts';

const rec = (id: string, concept: string, stamp: number, body: Rec['body'], to: string[] = []) => ({
  id,
  concept,
  author: 'ana',
  stamp,
  entity: stamp % 2 === 0 ? 'even' : 'odd',
  refs: to.map((target) => ({ role: 'about', target })),
  body,
});
const POINTS: Table = {
  concept: 'level@1',
  each: { kind: 'points', path: 'v', step: 'step' },
  columns: {
    time: { path: '@at', type: 'int' },
    level: { path: '@value', type: 'real' },
    unit: { path: 'unit', type: 'text' },
  },
};
const CELLS: Table = {
  concept: 'heat@1',
  each: {
    kind: 'cells',
    cells: 'v',
    axes: [
      { path: 'y', size: 2 },
      { path: 'x', size: 3 },
    ],
  },
  columns: {
    y: { path: '@at.y', type: 'int' },
    x: { path: '@at.x', type: 'int' },
    heat: { path: '@value', type: 'real' },
    from: { path: '@id', type: 'text' },
  },
};
const LINKS: Table = {
  concept: 'level@1',
  each: { kind: 'links' },
  columns: {
    from: { path: '@id', type: 'text' },
    role: { path: '@role', type: 'text' },
    to: { path: '@target', type: 'text' },
  },
};
const open = async (records: Rec[]): Promise<Log> => {
  const log = new Log({ engine: memoryEngine(), door: () => null });
  await log.append(records);
  return log;
};
const read = async (log: Log, table: Table) =>
  (await log.parts([table.concept])).flatMap((p) =>
    rowsOf(p, Object.values(table.columns), table.each),
  );

const STRETCHED = [
  rec('s', 'level@1', 10, { v: [1, 2.5], step: 4, unit: 'm' }, ['house', 'street']),
  rec('t', 'level@1', 11, { v: 7 }),
  rec('u', 'level@1', 12, { v: 'broken', unit: 'm' }, ['house']),
];

describe('a view says how a record becomes rows', () => {
  it('gives a number of a series at its time, however it is kept', async () => {
    expect(await read(await open(STRETCHED), POINTS)).toEqual([
      [6, 1, 'm'],
      [10, 2.5, 'm'],
      [11, 7, null],
    ]);
  });

  it('gives a cell at its place in the whole array, and passes over what is no block', async () => {
    const log = await open([
      rec('a', 'heat@1', 1, { y: 2, x: 3, v: [1, 2, 3, 4, 5, 6] }),
      rec('b', 'heat@1', 2, { y: 0, x: 0, v: [1] }),
      rec('c', 'heat@1', 3, { y: 0.5, x: 0, v: [1, 2, 3, 4, 5, 6] }),
    ]);
    expect(await read(log, CELLS)).toEqual([
      [2, 3, 1, 'a'],
      [2, 4, 2, 'a'],
      [2, 5, 3, 'a'],
      [3, 3, 4, 'a'],
      [3, 4, 5, 'a'],
      [3, 5, 6, 'a'],
    ]);
  });

  it('gives the links of a record', async () => {
    expect(await read(await open(STRETCHED), LINKS)).toEqual([
      ['s', 'about', 'house'],
      ['s', 'about', 'street'],
      ['u', 'about', 'house'],
    ]);
  });
});

const about = { version: 1, metatype: 'organisational', archetype: 'numerical' } as const;
const schema = defineSchema({
  point: {
    concept: { ...about, name: 'level-point' },
    fields: {
      time: { type: 'number', min: 0 },
      level: { type: 'number' },
      unit: { type: 'string', optional: true },
    },
  },
});

describe('Prisma and Drizzle queries read a view as they read a concept', () => {
  const over = (log: Log, access: Access = { may: () => true }) =>
    syntaxOf(
      new Engine({
        schema,
        store: withViews(log, { 'level-point@1': POINTS }),
        access,
        hash: (text) => sha256Hex(new TextEncoder().encode(text)),
        now: () => 100,
        authentic: () => true,
      }),
      'ana',
    );

  it('answers alike over single numbers and over stretches, settled', async () => {
    const alone = await open([
      rec('1', 'level@1', 6, { v: 1, unit: 'm' }),
      rec('2', 'level@1', 10, { v: 2.5, unit: 'm' }),
      rec('3', 'level@1', 11, { v: 7 }),
    ]);
    for (const log of [alone, await open(STRETCHED)]) {
      const q = over(log);
      const found = await q.prisma({ point: { findMany: { where: { level: { gt: 2 } } } } });
      if (found.kind !== 'response') throw new Error(found.kind);
      expect(found.standing).toBe('settled');
      expect(found.value.map((r) => [r.time, r.level]).sort()).toEqual([
        [10, 2.5],
        [11, 7],
      ]);
      const same = await q.drizzle({ point: { findMany: { where: { level: { gt: 2 } } } } });
      expect(same).toMatchObject({ standing: 'settled', value: found.value });
    }
  });

  it('names the record a row comes from, and gives a row by its id', async () => {
    const store = withViews(await open(STRETCHED), { 'level-point@1': POINTS });
    expect(
      await store.scan({
        ids: ['s#level-point@1#1', 'nobody#level-point@1#0', 's#level-point@1#7'],
      }),
    ).toEqual([
      {
        id: 's#level-point@1#1',
        concept: 'level-point@1',
        author: 'ana',
        stamp: 10,
        entity: 'even',
        refs: [{ role: 'made-from', target: 's' }],
        body: { time: 10, level: 2.5, unit: 'm' },
      },
    ]);
    const ids = async (s: object) => (await store.scan(s)).map((r) => r.id).sort();
    expect(await ids({ targets: ['t'] })).toEqual(['t#level-point@1#0']);
    expect(await ids({ concepts: ['level-point@1'], entities: ['odd'] })).toEqual([
      't#level-point@1#0',
    ]);
    // The log's own records are there too.
    expect(await ids({ entities: ['odd'] })).toEqual(['t', 't#level-point@1#0']);
    expect(await ids({ concepts: [] })).toEqual([]);
    expect(await ids({ concepts: ['level@1'] })).toEqual(['s', 't', 'u']);
  });

  it('writes nothing through a view, and refuses one whose rows are taken back', async () => {
    const log = await open([]);
    const store = withViews(log, { 'level-point@1': POINTS });
    const made = rec('x', 'level-point@1', 1, {});
    await expect(store.append([made])).rejects.toThrow('is a view');
    expect(() => withViews(log, { 'p@1': { ...POINTS, frontier: 'tips' } })).toThrow('latest');
  });
});
