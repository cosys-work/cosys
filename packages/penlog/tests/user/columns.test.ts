import Database from 'better-sqlite3';
import { generateSigningKey } from '@cosys/crypto';
import type { Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { Log, type Part, type Readable } from '../../src/kernel/log.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import { memoryRemote } from '../../src/kernel/remote.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';
import { anything } from '../../src/testing.ts';
import { putBlock } from '../../src/user/blocks.ts';
import { columnsOf, laid, type Laid } from '../../src/user/columns.ts';
import { MissingPiece, type Pieces } from '../../src/user/files.ts';
import plans from './plans.json';
import { FREE, TABLES, VIEWED, VIEWS } from '../../src/user/queries.ts';
import { Sql, type BatchPart, type PlanEngine, type SqlRow } from '../../src/user/sql.ts';
import type { Cell, Column } from '../../src/user/table.ts';
import { rowsOfEach } from '../../src/user/views.ts';

const SHAPED = { 'reading@1': { 'deep.x': 'real' } } as const;

const bit = (bits: Uint8Array, i: number): boolean =>
  (((bits[i >> 3] as number) >> (i & 7)) & 1) === 1;

/** What a reader of Arrow makes of a column. */
function readOf(c: Laid, rows: number): Cell[] {
  const text = new TextDecoder('utf-8', { fatal: true });
  return Array.from({ length: rows }, (_, i) => {
    if (c.valid && !bit(c.valid, i)) return null;
    if (c.type === 'bool') return bit(c.data, i);
    if (c.type === 'text') return text.decode(c.data.subarray(c.offsets[i], c.offsets[i + 1]));
    return Number(c.data[i]);
  });
}

describe('columns as Arrow lays them out', () => {
  const all: [Column['type'], Cell[]][] = [
    ['int', [0, 1, -1, 2 ** 32, -(2 ** 32) - 5, 2 ** 53 - 1, -(2 ** 53) + 1, null]],
    ['real', [0.1, -2.5, 1e300, null, 3]],
    ['bool', [true, false, null, true, true, false, true, false, true]],
    ['text', ['a', '', null, 'plain']],
    ['text', ['é', null, '', '𐍈x', 'plain']],
    ['text', []],
  ];
  it('gives back every value, and says which are missing', () => {
    for (const [type, cells] of all) {
      const column = laid('c', type, cells);
      expect(readOf(column, cells.length)).toEqual(cells);
      expect(column.valid === undefined).toBe(!cells.includes(null));
    }
  });
});

type Rows = { readonly columns: readonly string[]; readonly rows: readonly (readonly Cell[])[] };

/** SQLite in place of DataFusion, over the SQL that a plan came from. */
function answered(tables: Readonly<Record<string, Rows>>, plan: Uint8Array): SqlRow[] {
  const db = new Database(':memory:');
  for (const [name, { columns, rows }] of Object.entries(tables)) {
    db.exec(`create table ${name} (${columns.join(', ')})`);
    const put = db.prepare(`insert into ${name} values (${columns.map(() => '?').join(', ')})`);
    for (const row of rows) put.run(...row.map((c) => (typeof c === 'boolean' ? Number(c) : c)));
  }
  const text = Buffer.from(plan).toString('base64');
  const sql = Object.entries(plans).find(([, p]) => p === text)?.[0] as string;
  return db.prepare(sql).all() as SqlRow[];
}
const produceSubstrait = async (_: unknown, sql: string): Promise<Uint8Array> =>
  new Uint8Array(Buffer.from((plans as Record<string, string>)[sql] as string, 'base64'));

/** Is given its tables as rows. */
const plain: PlanEngine = {
  produceSubstrait,
  runSubstrait: async (tables, plan) => {
    const named = Object.entries(tables).map(
      ([n, t]) => [n, { columns: t.columns.map(([c]) => c), rows: t.rows }] as const,
    );
    return answered(Object.fromEntries(named), plan);
  },
};

/** Holds columns, and counts how many batches it was given. */
function holding(): PlanEngine & { held: number } {
  const engine = {
    held: 0,
    produceSubstrait,
    hold: (n: number, columns: readonly Laid[]): Rows => {
      engine.held++;
      const cells = columns.map((c) => readOf(c, n));
      const rows = Array.from({ length: n }, (_, i) => cells.map((c) => c[i] as Cell));
      return { columns: columns.map((c) => c.name), rows };
    },
    runBatches: async (
      tables: Readonly<Record<string, readonly BatchPart[]>>,
      plan: Uint8Array,
    ) => {
      const named = Object.entries(tables).map(([n, parts]) => {
        const { columns } = parts[0]?.batch as Rows;
        const rows = parts.flatMap(({ batch, rows: at }) =>
          at ? [...at].map((i) => (batch as Rows).rows[i] as Cell[]) : (batch as Rows).rows,
        );
        return [n, { columns, rows }] as const;
      });
      return answered(Object.fromEntries(named), plan);
    },
  };
  return engine;
}

const record = (i: number): Rec => ({
  id: `r${i}`,
  concept: i % 4 === 3 ? 'note@1' : 'reading@1',
  author: 'ana',
  stamp: i,
  entity: `é${i % 5}`,
  refs: i % 4 === 3 ? [{ role: 'about', target: `r${i - 1}` }] : [],
  body:
    i % 4 === 3
      ? { q: `q${i}` }
      : { ...(i % 3 > 0 && { n: i % 7 }), deep: { x: i / 4 }, yes: i % 2 === 0 },
});

const sorted = (rows: readonly SqlRow[]): string[] => rows.map((r) => JSON.stringify(r)).sort();

describe('SQL over an engine that holds columns', () => {
  it('answers as one that is given rows, also of a time, and of a table with no rows', async () => {
    const log = new Log({ engine: memoryEngine(), door: () => null });
    for (let i = 0; i < 60; i += 20)
      await log.append(Array.from({ length: 20 }, (_, k) => record(i + k)));
    const empty = new Log({ engine: memoryEngine(), door: () => null });
    for (const l of [log, empty]) {
      const [a, b] = [plain, holding()].map(
        (engine) => new Sql({ log: l, engine, tables: TABLES }),
      );
      for (const q of FREE)
        for (const asOf of [undefined, 33]) {
          const [x, y] = [
            await (a as Sql).ask(q, asOf === undefined ? {} : { asOf }),
            await (b as Sql).ask(q, asOf === undefined ? {} : { asOf }),
          ];
          if (x.kind !== 'response' || y.kind !== 'response') throw new Error(q);
          expect([q, asOf, sorted(y.rows)]).toEqual([q, asOf, sorted(x.rows)]);
        }
    }
  });

  it('hands a tile over once, whatever is asked of it', async () => {
    const log = new Log({ engine: memoryEngine(), door: () => null });
    await log.append(Array.from({ length: 20 }, (_, i) => record(i)));
    const engine = holding();
    const sql = new Sql({ log, engine, tables: TABLES });
    await sql.ask('select r.id from r cross join s');
    const { held } = engine;
    await sql.ask('select id, n from r where n >= 2');
    await sql.ask('select r.id from r cross join s', { asOf: 10 });
    expect(engine.held).toBe(held);
    await log.append([record(20)]);
    await sql.ask('select id, n from r where n >= 2');
    expect(engine.held).toBe(held + 1);
  });
});

describe('SQL over views', () => {
  const level = (id: string, stamp: number, body: object): Rec => ({
    id,
    concept: 'level@1',
    author: 'ana',
    stamp,
    entity: 'river',
    refs: [{ role: 'about', target: 'river' }],
    body: { unit: 'm', ...body },
  });
  const rowsFor = async (log: Readable, q: string, engine: PlanEngine, pieces?: Pieces) => {
    const o = { log, engine, tables: VIEWS, ...(pieces && { pieces }) };
    const a = await new Sql(o).ask(q);
    if (a.kind !== 'response') throw new Error(q);
    expect([q, a.standing]).toEqual([q, 'settled']);
    return { rows: sorted(a.rows), redacted: a.redacted };
  };

  it('answers alike for single numbers and for stretches, one of which ends after the time asked for', async () => {
    const values = [3, 4.5, 1, 8, 2.25, 6];
    const alone = values.map((v, i) => level(`a${i}`, 2 + i * 4, { v }));
    const stretched = [
      level('s', 6, { v: values.slice(0, 2), step: 4 }),
      level('t', 22, { v: values.slice(2), step: 4 }),
    ];
    const heat: Rec = {
      ...level('h', 1, { y: 2, x: 3, v: [1, 2, 3, 4, 5, 6] }),
      concept: 'heat@1',
    };
    for (const engine of [plain, holding()]) {
      const [one, many] = await Promise.all(
        [alone, stretched].map(async (records) => {
          const shapes = { 'heat@1': { y: 'int', x: 'int' } } as const;
          const log = new Log({ engine: memoryEngine(), door: () => null, shapes });
          for (const r of [...records, heat]) await log.append([r]);
          return log;
        }),
      );
      const [between, by, cells, links, count] = VIEWED;
      for (const q of [between, by, cells, count])
        expect((await rowsFor(many as Log, q, engine)).rows).toEqual(
          (await rowsFor(one as Log, q, engine)).rows,
        );
      expect((await rowsFor(many as Log, between, engine)).rows).toEqual([
        '{"at":10,"level":1}',
        '{"at":6,"level":4.5}',
      ]);
      expect((await rowsFor(one as Log, cells, engine)).rows).toEqual([
        '{"x":3,"high":4}',
        '{"x":4,"high":5}',
      ]);
      expect((await rowsFor(many as Log, links, engine)).rows).toHaveLength(2);
    }
  });

  it('reads a block that lies in pieces, and refuses to leave one out', async () => {
    const pieces = memoryRemote();
    const v = await putBlock(pieces, { shape: [2, 3], data: [1, 2, 3, 4, 5, 6] });
    const heat: Rec = { ...level('h', 1, { y: 2, x: 3, v }), concept: 'heat@1' };
    const cells = VIEWED[2];
    for (const engine of [plain, holding()]) {
      const log = new Log({ engine: memoryEngine(), door: () => null });
      await log.append([heat]);
      expect((await rowsFor(log, cells, engine, pieces)).rows).toEqual([
        '{"x":3,"high":4}',
        '{"x":4,"high":5}',
      ]);
      const other = new Log({ engine: memoryEngine(), door: () => null });
      await other.append([heat]);
      await expect(rowsFor(other, cells, engine)).rejects.toThrow(MissingPiece);
    }
  });

  it('names a redacted stretch when only its numbers are counted, since how many it had is gone', async () => {
    const log = await SealedLog.open({
      engine: memoryEngine(),
      vault: memoryVault(),
      signer: signerOf(generateSigningKey()),
      door: () => null,
      content: anything,
    });
    const ids = await log.append(
      [6, 22].map((stamp) => {
        const { id: _, author: __, ...draft } = level('', stamp, { v: [1, 2], step: 4 });
        return draft;
      }),
    );
    await log.redact([ids[0] as string], { stamp: 30 });
    const [, , , links, count] = VIEWED;
    expect(await rowsFor(log, count, holding())).toEqual({
      rows: ['{"c":2}'],
      redacted: [ids[0]],
    });
    // A redaction leaves the links.
    expect(await rowsFor(log, links, holding())).toMatchObject({ redacted: [] });
    expect((await rowsFor(log, links, holding())).rows).toHaveLength(2);
  });
});

it('reads a number with a fraction as one', async () => {
  const x: Column = { path: 'deep.x', type: 'real' };
  const cells: Cell[] = [0.5, null, 2, null];
  const log = new Log({ engine: memoryEngine(), door: () => null, shapes: SHAPED });
  await log.append(
    [0.5, 'text', 2, null].map((v, i) => ({ ...record(i * 4), body: { deep: { x: v } } })),
  );
  const [part] = await log.parts(['reading@1']);
  const [column] = columnsOf(rowsOfEach((part as Part).tile, undefined), { x });
  expect(readOf(column as Laid, 4)).toEqual(cells);
});
