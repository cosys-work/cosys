import { gen, mulberry32, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { Log } from '../../src/kernel/log.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';
import { csvOf, exported, flatFrontier, type Flat } from '../../src/user/frontier.ts';
import plans from './plans.json' with { type: 'json' };
import { TABLES } from '../../src/user/queries.ts';
import { Sql, type PlanEngine } from '../../src/user/sql.ts';
import type { Table } from '../../src/user/table.ts';
import { anything } from '../../src/testing.ts';

const door = (): null => null;
const version = (id: string, entity: string, stamp: number, old: string[], body: object): Rec => ({
  id,
  concept: 'reading@1',
  author: 'ana',
  stamp,
  entity,
  refs: old.map((target) => ({ role: 'supersedes', target })),
  body: body as Rec['body'],
});
const logOf = async (records: readonly Rec[], size = 3): Promise<Log> => {
  const log = new Log({ engine: memoryEngine(), door });
  for (let i = 0; i < records.length; i += size) await log.append(records.slice(i, i + size));
  return log;
};
const ids = ({ rows }: Flat): string[] => rows.map((r) => r[1] as string);
const cell = ({ columns, rows }: Flat, id: string, name: string): unknown =>
  rows.find((r) => r[1] === id)?.[columns.findIndex(([n]) => n === name)];

/** Versions of a few entities, each made from some that came before it. */
const draw = (r: () => number): Rec[] => {
  const out: Rec[] = [];
  for (let i = 0; i < gen.int(1, 14)(r); i++) {
    const entity = gen.pick(['p1', 'p2', 'p3'])(r);
    const old = out.filter((x) => x.entity === entity && r() < 0.4).map((x) => x.id);
    out.push(version(`r${String(i).padStart(2, '0')}`, entity, gen.int(0, 9)(r), old, { n: i }));
  }
  return out;
};
/** The frontier by its definition. */
const plainly = (records: readonly Rec[], asOf: number): Map<string, Rec[]> => {
  const held = records.filter((x) => x.stamp <= asOf);
  const old = new Set(held.flatMap((x) => x.refs.map((y) => y.target)));
  const depth = (x: Rec): number =>
    1 +
    Math.max(
      0,
      ...x.refs.map((y) => {
        const before = held.find((z) => z.id === y.target);
        return before ? depth(before) : 0;
      }),
    );
  const out = new Map<string, Rec[]>();
  for (const x of held.filter((y) => !old.has(y.id)))
    out.set(x.entity, [...(out.get(x.entity) ?? []), x]);
  for (const all of out.values())
    all.sort((a, b) => depth(b) - depth(a) || b.stamp - a.stamp || (a.id < b.id ? 1 : -1));
  return out;
};

describe('the frontier', () => {
  it('is the same in whatever order versions come, at any time asked about', async () => {
    for (let seed = 1; seed <= 150; seed++) {
      const r = mulberry32(seed);
      const records = draw(r);
      const turned = [...records].sort(
        (a, b) => ((a.id.charCodeAt(2) * seed) % 7) - ((b.id.charCodeAt(2) * seed) % 7),
      );
      const asOf = gen.int(0, 9)(r);
      const right = plainly(records, asOf);
      const all = [...right.values()].flat().map((x) => x.id);
      for (const log of [await logOf(records), await logOf(turned, 1), await logOf(turned, 20)]) {
        const tips = await flatFrontier(log, { concept: 'reading@1', asOf, frontier: 'tips' });
        expect([seed, ids(tips.value).sort()]).toEqual([seed, all.sort()]);
        const head = await flatFrontier(log, { concept: 'reading@1', asOf });
        expect([seed, ids(head.value).sort()]).toEqual([
          seed,
          [...right.values()].map((x) => (x[0] as Rec).id).sort(),
        ]);
        for (const x of [...right.values()].flat())
          expect(cell(tips.value, x.id, '_tips')).toBe(right.get(x.entity)?.length);
        await log.cut('reading@1');
        expect((await flatFrontier(log, { concept: 'reading@1', asOf })).value).toEqual(head.value);
      }
    }
  });

  it('follows a long line of versions', async () => {
    const line = Array.from({ length: 20_000 }, (_, i) =>
      version(
        `v${String(i).padStart(5, '0')}`,
        'p1',
        1,
        i ? [`v${String(i - 1).padStart(5, '0')}`] : [],
        {},
      ),
    );
    const log = await logOf(line.reverse(), 5000);
    expect(ids((await flatFrontier(log, { concept: 'reading@1' })).value)).toEqual(['v19999']);
  });

  it('is replaced by a version of a later concept, and stays as it was in a snapshot', async () => {
    const log = await logOf([
      version('a', 'p1', 1, [], { n: 1 }),
      version('b', 'p2', 1, [], { n: 2 }),
    ]);
    await log.snapshot('march');
    await log.append([{ ...version('c', 'p1', 2, ['a'], { m: 1 }), concept: 'reading@2' }]);
    const now = await flatFrontier(log, { concept: 'reading@1' });
    expect([ids(now.value), now.cut.size]).toEqual([['b'], 3]);
    const march = await log.asOf((await log.snapshots()).get('march') as string | null);
    expect(ids((await flatFrontier(march, { concept: 'reading@1' })).value)).toEqual(['a', 'b']);
  });

  it('brings no old version back when the latest is redacted', async () => {
    const log = await SealedLog.open({
      content: anything,
      engine: memoryEngine(),
      vault: memoryVault(),
      signer: signerOf(new Uint8Array(32).fill(7)),
      door,
    });
    const draft = (n: number, old: string[]) => ({
      concept: 'reading@1',
      stamp: n,
      entity: 'p1',
      refs: old.map((target) => ({ role: 'supersedes', target })),
      body: { n },
    });
    const [first] = await log.append([draft(1, [])]);
    const [second] = await log.append([draft(2, [first as string])]);
    expect(ids((await flatFrontier(log, { concept: 'reading@1' })).value)).toEqual([second]);
    await log.redact([second as string], { stamp: 3 });
    const after = await flatFrontier(log, { concept: 'reading@1' });
    expect([ids(after.value), after.redacted]).toEqual([[], [second]]);
  });
});

describe('SQL over a frontier', () => {
  const engine: PlanEngine = {
    produceSubstrait: async (_, sql) =>
      new Uint8Array(Buffer.from((plans as Record<string, string>)[sql] as string, 'base64')),
    runSubstrait: async (tables) =>
      (tables['r']?.rows ?? [])
        .map(([id]) => ({ id: String(id) }))
        .sort((a, b) => (a.id < b.id ? -1 : 1)),
  };
  const table = (frontier?: 'head' | 'tips'): Table => ({
    ...(TABLES['r'] as Table),
    ...(frontier && { frontier }),
  });
  const q = 'select id, n from r where n >= 2';

  it('says that a later version can take a row back', async () => {
    const log = await logOf([
      version('a', 'p1', 1, [], { n: 2 }),
      version('b', 'p1', 5, ['a'], { n: 3 }),
      version('c', 'p1', 4, ['a'], { n: 4 }),
    ]);
    const ask = (frontier?: 'head' | 'tips') =>
      new Sql({ log, engine, tables: { r: table(frontier) } });
    expect(await ask().judge(q)).toMatchObject({ standing: 'free' });
    expect(await ask('head').judge(q)).toMatchObject({ standing: 'close', tables: ['r'] });
    expect(await ask('head').ask(q)).toMatchObject({
      kind: 'deferral',
      why: 'a later version can replace one in r',
    });
    expect(await ask('head').ask(q, { asHeld: true })).toMatchObject({
      standing: 'as-held',
      rows: [{ id: 'b' }],
      cut: { size: 3 },
    });
    expect(await ask('tips').ask(q, { asHeld: true })).toMatchObject({
      rows: [{ id: 'b' }, { id: 'c' }],
    });
    expect(await ask('tips').ask(q, { asHeld: true, asOf: 1 })).toMatchObject({
      rows: [{ id: 'a' }],
      cut: { size: 1 },
    });
  });
});

describe('a flat export', () => {
  const log = () =>
    logOf([
      version('a', 'p1', 1, [], {
        n: 1,
        home: { city: 'Pokhara, "East"', tags: ['x', 1] },
        note: '=1+1',
        real: 1,
        mixed: 1,
        _id: 'mine',
      }),
      version('b', 'p2', 2, [], { n: null, yes: true, real: 0.5, mixed: 'two', home: {} }),
    ]);

  it('gives each value a column of its own, typed by what is in it', async () => {
    const { value } = await flatFrontier(await log(), { concept: 'reading@1' });
    expect(Object.fromEntries(value.columns)).toEqual({
      _entity: 'text',
      _id: 'text',
      _author: 'text',
      _updated: 'int',
      _tips: 'int',
      'body._id': 'text',
      home: 'text',
      'home.city': 'text',
      'home.tags': 'text',
      mixed: 'text',
      n: 'int',
      note: 'text',
      real: 'real',
      yes: 'bool',
    });
    expect(cell(value, 'a', 'home.tags')).toBe('["x",1]');
    expect([cell(value, 'a', 'mixed'), cell(value, 'b', 'mixed')]).toEqual(['1', 'two']);
    expect(cell(value, 'b', 'n')).toBe(null);
  });

  it('writes CSV that a spreadsheet reads as text and runs none of', async () => {
    const text = csvOf((await flatFrontier(await log(), { concept: 'reading@1' })).value);
    const [head, first] = text.split('\r\n');
    expect(head).toBe(
      '_entity,_id,_author,_updated,_tips,body._id,home,home.city,home.tags,mixed,n,note,real,yes',
    );
    expect(first).toBe(`p1,a,ana,1,1,mine,,"Pokhara, ""East""","[""x"",1]",1,1,'=1+1,1,`);
    expect(csvOf({ columns: [['n', 'int']], rows: [[-5]] })).toBe('n\r\n-5\r\n');
  });

  it('names the file by what it was read from, so the same records make the same file', async () => {
    const one = await exported(await log(), { concept: 'reading@1', asOf: 9 }, 'parquet');
    const again = await exported(await log(), { concept: 'reading@1', asOf: 9 }, 'parquet');
    expect(one).toEqual(again);
    expect(one.value.name).toMatch(/^reading@1-head-9-[0-9a-f]{8}\.parquet$/);
    const more = await log();
    await more.append([version('c', 'p1', 3, ['a'], { n: 9 })]);
    const later = await exported(more, { concept: 'reading@1', asOf: 9 }, 'parquet');
    expect(later.value.name).not.toBe(one.value.name);
  });
});
