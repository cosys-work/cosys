import { sha256Hex, sha256Bytes } from '@cosys/crypto';
import { gen, mulberry32, type Rec } from '@cosys/meta';
import { clientOf, defineSchema, Engine as Prism } from '@cosys/prismql';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { Log } from '../../src/kernel/log.ts';
import { memoryRemote } from '../../src/kernel/remote.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';
import { decodeTile, encodeTile, type Shapes } from '../../src/kernel/tile.ts';
import { among, rowsIn, type Among } from '../../src/user/answer.ts';
import { holds, type Json } from '../../src/user/json.ts';
import { proposed } from '../../src/kernel/lookup.ts';
import { slice } from '../../src/user/arrays.ts';
import { containing, heads, versions } from '../../src/user/modes.ts';
import { parquetFiles, parquetOf } from '../../src/user/parquet.ts';
import { judge, type Way } from '../../src/user/plan.ts';
import plans from './plans.json';
import { CLOCKED, FREE, GIVEN, NOT_FREE, TABLES } from '../../src/user/queries.ts';
import { buckets, changes, latest, matched, means, moving, points, windows } from '../../src/user/series.ts';
import { Sql, type PlanEngine, type SqlAnswer, type SqlRow } from '../../src/user/sql.ts';
import type { Came, Following } from '../../src/user/follow.ts';
import type { Table } from '../../src/user/table.ts';
import { nearest, within } from '../../src/user/vectors.ts';
import { leastOf, reached, writtenBy } from '../../src/user/why.ts';
import { anything } from '../../src/testing.ts';

const planOf = (sql: string): Uint8Array => {
  const found = (plans as Record<string, string>)[sql];
  if (!found) throw new Error(`no plan for: ${sql}`);
  return new Uint8Array(Buffer.from(found, 'base64'));
};

/** DataFusion's plans, answered by SQLite from the SQL they came from. `npm run live` runs DataFusion. */
function stand(): PlanEngine & { runs: number; read: number } {
  const byPlan = new Map(Object.entries(plans).map(([sql, p]) => [p, sql]));
  const engine = {
    runs: 0,
    read: 0,
    produceSubstrait: async (_: unknown, sql: string) => planOf(sql),
    runSubstrait: async (tables, plan) => {
      engine.runs++;
      const db = new Database(':memory:');
      for (const [name, { columns, rows }] of Object.entries(tables)) {
        db.exec(`create table ${name} (${columns.map(([c]) => c).join(', ')})`);
        const put = db.prepare(`insert into ${name} values (${columns.map(() => '?').join(', ')})`);
        engine.read += rows.length;
        for (const row of rows)
          put.run(...row.map((c) => (typeof c === 'boolean' ? Number(c) : c)));
      }
      const sql = byPlan.get(Buffer.from(plan).toString('base64')) as string;
      return db.prepare(sql).all() as SqlRow[];
    },
  } satisfies PlanEngine & { runs: number; read: number };
  return engine;
}

const recordOf = (i: number): Rec => {
  const r = mulberry32(i * 7 + 1);
  const reading = r() < 0.7;
  const words = ['p1', 'p2', 'q'];
  return {
    id: `r${String(i).padStart(2, '0')}`,
    concept: reading ? 'reading@1' : 'note@1',
    author: 'ana',
    stamp: gen.int(0, 30)(r),
    entity: gen.pick(words)(r),
    refs: reading
      ? []
      : [{ role: 'about', target: `r${String(gen.int(0, 40)(r)).padStart(2, '0')}` }],
    body: reading
      ? { n: r() < 0.1 ? null : gen.int(0, 6)(r), deep: { x: r() }, yes: r() < 0.5 }
      : { q: gen.pick(words)(r) },
  };
};
const shapes: Shapes = { 'reading@1': { n: 'int', 'deep.x': 'real', yes: 'bool' } };
const door = (): null => null;
const logOf = async (records: readonly Rec[], shapes_: Shapes = {}, size = 4): Promise<Log> => {
  const log = new Log({ engine: memoryEngine(), door, shapes: shapes_ });
  for (let i = 0; i < records.length; i += size) await log.append(records.slice(i, i + size));
  return log;
};
const rowsGiven = (a: SqlAnswer): readonly SqlRow[] => (a.kind === 'response' ? a.rows : []);
const text = (rows: readonly SqlRow[]): string[] => rows.map((r) => JSON.stringify(r)).sort();
const draw = (r: () => number): Rec[] => {
  const ids = Array.from({ length: gen.int(0, 25)(r) }, () => gen.int(0, 40)(r));
  return [...new Set(ids)].map(recordOf);
};

/** Whether each row of `a` has a row of its own in `b` that it could have grown into. */
function grows(a: readonly SqlRow[], b: readonly SqlRow[], ways: Record<string, Way>): boolean {
  const may = (x: SqlRow, y: SqlRow): boolean =>
    Object.keys(ways).every((c) => {
      const [p, q] = [x[c] ?? null, y[c] ?? null];
      if (p === q) return true;
      if (ways[c] === 'fixed') return false;
      return p === null || (q !== null && (ways[c] === 'up' ? q > p : q < p));
    });
  const owner = new Map<number, number>();
  const place = (i: number, tried: Set<number>): boolean =>
    b.some((y, j) => {
      if (tried.has(j) || !may(a[i] as SqlRow, y)) return false;
      tried.add(j);
      const now = owner.get(j);
      if (now !== undefined && !place(now, tried)) return false;
      owner.set(j, i);
      return true;
    });
  return a.every((_, i) => place(i, new Set()));
}

describe('whom an answer rests on', () => {
  const by = (all: readonly Rec[]): Rec[] =>
    all.map((x, i) => ({ ...x, author: ['ana', 'bo', 'cy'][i % 3] as string }));

  it('gives records that make the row alone, and none that could be left out', async () => {
    const r = mulberry32(23);
    let found = 0;
    for (const q of FREE) {
      const all = by(draw(r));
      const sql = new Sql({ log: await logOf(all, shapes), engine: stand(), tables: TABLES });
      const answer = await sql.ask(q);
      if (answer.kind !== 'response' || answer.standing !== 'settled') throw new Error(q);
      const { ways } = answer;
      const gives = async (some: readonly Rec[], row: SqlRow): Promise<boolean> => {
        const less = new Sql({ log: await logOf(some, shapes), engine: stand(), tables: TABLES });
        const now = await less.ask(q);
        return now.kind === 'response' && reached(row, now.rows, ways);
      };
      for (const row of answer.rows.slice(0, 2)) {
        const why = await sql.why(q, row);
        if (why.kind !== 'response') throw new Error(`${q}: ${why.reason}`);
        const behind = all.filter((x) => why.records.includes(x.id));
        expect(await gives(behind, row), q).toBe(true);
        for (const x of behind)
          expect(
            await gives(
              behind.filter((y) => y !== x),
              row,
            ),
            q,
          ).toBe(false);
        expect(why.authors).toEqual([...new Set(behind.map((x) => x.author))].sort());
        // Whoever trusts those authors finds the row.
        const theirs = writtenBy(await logOf(all, shapes), why.authors);
        const seen = await new Sql({ log: theirs, engine: stand(), tables: TABLES }).ask(q);
        expect(seen.kind === 'response' && reached(row, seen.rows, ways), q).toBe(true);
        found++;
      }
    }
    expect(found).toBeGreaterThan(40);
  });

  it('says no to a row that may be taken back, is not there, or needs too many', async () => {
    const all = Array.from({ length: 30 }, (_, i) => recordOf(i));
    const sql = new Sql({ log: await logOf(all, shapes), engine: stand(), tables: TABLES });
    const [open = ''] = NOT_FREE;
    expect(await sql.why(open, {})).toMatchObject({ kind: 'refusal' });
    expect(await sql.why('select distinct e from r', { e: 'nobody' })).toMatchObject({
      reason: 'no 100 records or fewer give this row',
    });
    const count = await sql.ask('select count(*) c from r');
    const row = (count.kind === 'response' && count.rows[0]) || {};
    expect(await sql.why('select count(*) c from r', row, { most: 5 })).toMatchObject({
      reason: 'no 5 records or fewer give this row',
    });
  });

  it('names what was redacted only of the authors it takes', async () => {
    const one = signerOf(new Uint8Array(32).fill(5));
    const two = signerOf(new Uint8Array(32).fill(6));
    const engine = memoryEngine();
    const vault = memoryVault();
    const lost: string[] = [];
    for (const signer of [one, two]) {
      const log = await SealedLog.open({ content: anything, engine, vault, signer, door });
      const [id = ''] = await log.append([
        { concept: 'reading@1', stamp: 1, entity: 'p1', refs: [], body: { n: 1 } },
      ]);
      await log.redact([id], { stamp: 2 });
      lost.push(id);
    }
    const log = await SealedLog.open({ content: anything, engine, vault, signer: one, door });
    const seen = writtenBy(log, [one.author]);
    expect((await seen.lostOf?.('reading@1'))?.redacted).toEqual([lost[0]]);
    expect((await containing(seen, 'reading@1', {})).redacted).toEqual([lost[0]]);
  });

  it('asks few times for a few among many', async () => {
    const all = Array.from({ length: 10_000 }, (_, i) => i);
    let asked = 0;
    const enough = async (some: readonly number[]): Promise<boolean> => {
      asked++;
      return [17, 4_000, 9_999].every((x) => some.includes(x));
    };
    expect(await leastOf(all, enough, 10)).toEqual([17, 4_000, 9_999]);
    expect(asked).toBeLessThan(90);
  });

  it('shows the log as the chosen authors wrote it, to every reader', async () => {
    const r = mulberry32(5);
    for (let run = 0; run < 20; run++) {
      const all = by(draw(r));
      const theirs = all.filter((x) => x.author !== 'cy');
      const seen = writtenBy(await logOf(all, shapes), ['ana', 'bo']);
      const alone = await logOf(theirs, shapes);
      const [concept, entity] = ['reading@1', 'p1'];
      for (const f of [{}, { entity }, { from: 5, to: 20 }, { where: { n: 3 } }] as Among[]) {
        const ids = async (log: Parameters<typeof among>[0]): Promise<string[]> =>
          [...rowsIn(await among(log, concept, f))].map(([t, at]) => t.ids[at] as string).sort();
        expect(await ids(seen)).toEqual(await ids(alone));
      }
      const heldBy = async (log: Parameters<typeof heads>[0]): Promise<string[]> =>
        (await heads(log, { concept, entity })).value.map((x) => x.id).sort();
      expect(await heldBy(seen)).toEqual(await heldBy(alone));
      const scanned = async (log: Parameters<typeof heads>[0]): Promise<string[]> =>
        (await log.scan({ concepts: ['note@1'] })).map((x) => x.id).sort();
      expect(await scanned(seen)).toEqual(await scanned(alone));
    }
  });
});

describe('the judge of plans', () => {
  it('lets through what only grows, and nothing else', () => {
    for (const q of FREE) expect([q, judge(planOf(q)).standing]).toEqual([q, 'free']);
    for (const q of NOT_FREE) expect([q, judge(planOf(q)).standing]).toEqual([q, 'close']);
  });

  it('is right: a later record never takes back a free answer', async () => {
    const r = mulberry32(11);
    for (const q of FREE)
      for (let run = 0; run < 12; run++) {
        const [a, b] = [draw(r), draw(r)];
        const all = [...new Map([...a, ...b].map((x) => [x.id, x])).values()];
        const ask = async (rs: Rec[]) =>
          new Sql({ log: await logOf(rs), engine: stand(), tables: TABLES }).ask(q);
        const [less, more] = [await ask(a), await ask(all)];
        if (less.kind !== 'response' || less.standing !== 'settled') throw new Error(q);
        if (more.kind !== 'response') throw new Error(q);
        expect([q, grows(less.rows, more.rows, less.ways)]).toEqual([q, true]);
      }
  });

  it('refuses for a reason: a later record can take back most of the rest', async () => {
    const r = mulberry32(5);
    const kept: string[] = [];
    for (const q of NOT_FREE.filter((x) => !/rollup|>= all/.test(x))) {
      let lost = false;
      for (let run = 0; run < 60 && !lost; run++) {
        const [a, b] = [draw(r), draw(r)];
        const rows = async (rs: Rec[]) => {
          const tables = { log: await logOf(rs), engine: stand(), tables: TABLES };
          const answer = await new Sql(tables).ask(q, { asHeld: true });
          return answer.kind === 'response' ? answer.rows : [];
        };
        const all = [...new Map([...a, ...b].map((x) => [x.id, x])).values()];
        const less = await rows(a);
        const ways = Object.fromEntries(
          Object.keys(less[0] ?? {}).map((c) => [c, 'fixed' as const]),
        );
        lost = !grows(less, await rows(all), ways);
      }
      if (!lost) kept.push(q);
    }
    expect(kept).toEqual([]);
  });

  it('refuses a plan with a part it does not know, wherever a byte is changed', () => {
    const r = mulberry32(2);
    const same = (v: ReturnType<typeof judge>): string => JSON.stringify(v);
    for (const q of [...FREE, ...NOT_FREE]) {
      for (let i = 0; i < 100; i++) {
        const bad = planOf(q).slice();
        bad[gen.int(0, bad.length - 1)(r)] = gen.int(0, 255)(r);
        expect(() => judge(bad.subarray(0, gen.int(0, bad.length)(r)))).not.toThrow();
        expect(same(judge(bad))).toBe(same(judge(bad)));
      }
    }
    // A field added to an operator by a later version of the format.
    const plan = planOf(FREE[0] as string);
    expect(judge(Uint8Array.from([...plan, 0x52, 0x00]))).toMatchObject({ standing: 'close' });
  });
});

describe('SQL over a log', () => {
  const records = Array.from({ length: 40 }, (_, i) => recordOf(i));

  it('gives one answer however the records are laid out, on whichever device', async () => {
    const plain = await logOf(records);
    const packed = await logOf([...records].reverse(), shapes, 7);
    await packed.cut('reading@1');
    const remote = memoryRemote();
    const pulled = await logOf(records.slice(20), shapes, 3);
    await plain.push(remote);
    await pulled.pull(remote);
    for (const q of [...FREE, ...NOT_FREE.filter((x) => !/rollup|>= all/.test(x))]) {
      const answers = await Promise.all(
        [plain, packed, pulled].map((log) =>
          new Sql({ log, engine: stand(), tables: TABLES }).ask(q, { asHeld: true }),
        ),
      );
      const seen = answers.map((a) =>
        a.kind === 'response'
          ? JSON.stringify([a.standing, text(a.rows), 'cut' in a ? a.cut : null])
          : 'none',
      );
      expect([q, new Set(seen).size]).toEqual([q, 1]);
    }
  });

  it('works out a tile once, and skips the tiles a bound rules out', async () => {
    const rising = records
      .filter((r) => r.concept === 'reading@1')
      .map((r, i) => ({ ...r, body: { n: i, deep: { x: 1 }, yes: true } }));
    const log = await logOf(rising, shapes);
    const engine = stand();
    const sql = new Sql({ log, engine, tables: TABLES });
    const q = 'select id, cast(x as double) d from r where cast(x as double) > 0.5';
    await sql.ask(q);
    expect(engine).toMatchObject({ runs: 1, read: rising.length });
    await sql.ask(q);
    expect(engine.runs).toBe(1);
    await log.append([{ ...rising[0], id: 'late' } as Rec]);
    const answer = await sql.ask(q);
    expect(engine).toMatchObject({ runs: 2, read: rising.length + 1 });
    expect(answer).toMatchObject({ standing: 'settled', ways: { id: 'fixed', d: 'fixed' } });

    engine.read = 0;
    const few = await sql.ask("select id from r where 2 <= n and n < 5 and e = 'p1'");
    expect(engine.read).toBe(8);
    const want = rising
      .slice(2, 5)
      .filter((r) => r.entity === 'p1')
      .map((r) => ({ id: r.id }));
    if (few.kind !== 'response') throw new Error('expected an answer');
    expect(text(few.rows)).toEqual(want.map((x) => JSON.stringify(x)).sort());

    // A cut puts the same records in other tiles, and none is counted twice.
    await log.cut('reading@1');
    const cut = await sql.ask(q);
    expect(text(rowsGiven(cut))).toEqual(text(rowsGiven(answer)));
  });

  it('joins the totals of tiles, and makes ready before the first question', async () => {
    const free = (q: string) => {
      const v = judge(planOf(q));
      return v.standing === 'free' ? v.totals : 'not free';
    };
    expect(free('select e, count(*) c, max(n) high, min(n) low from r group by e')).toEqual([
      'key',
      'sum',
      'max',
      'min',
    ]);
    // A value counted once, a key left out, a key given twice for another, and a sum over the total.
    for (const q of [
      'select count(distinct e) c from r',
      'select count(*) c from r group by e, yes',
      'select e, e as again, count(*) c from r group by e, yes',
      'select n / 2 half, count(*) c from r group by n / 2',
      'select e from r group by e having count(*) >= 3',
      'select id from r where n is null or n <> 3',
    ])
      expect([q, free(q)]).toEqual([q, null]);

    const log = await logOf(records, shapes);
    const engine = stand();
    const sql = new Sql({ log, engine, tables: TABLES });
    const q = 'select count(*) c from r';
    const all = records.filter((r) => r.concept === 'reading@1').length;
    expect(await sql.ask(q)).toMatchObject({ rows: [{ c: all }], ways: { c: 'up' } });
    const { runs } = engine;
    await log.append([{ ...(records.find((r) => r.concept === 'reading@1') as Rec), id: 'late' }]);
    expect(await sql.ask(q)).toMatchObject({ rows: [{ c: all + 1 }] });
    expect(engine.runs).toBe(runs + 1);
  });

  it('defers what a later record could change, says why, and never trusts the clock', async () => {
    const sql = new Sql({ log: await logOf(records), engine: stand(), tables: TABLES });
    const q = NOT_FREE.find((x) => x.includes('avg')) as string;
    expect(await sql.ask(q)).toMatchObject({
      kind: 'deferral',
      needs: 'close',
      why: 'avg() can go up or down with the next record',
      proposal: { kind: 'close', concepts: ['reading@1'] },
    });
    for (const c of CLOCKED) expect(await sql.ask(c)).toMatchObject({ kind: 'deferral' });
    await expect(sql.ask(planOf(q), { under: 'x' })).resolves.toMatchObject({ kind: 'refusal' });
  });

  it('answers exactly under a close that PrismQL has counted, and as of a time', async () => {
    const seal = { kind: 'quorum', parties: ['ana', 'bina', 'chandra'], need: 2 } as const;
    const schema = defineSchema({
      reading: {
        concept: {
          version: 1,
          metatype: 'organisational',
          name: 'reading',
          archetype: 'numerical',
        },
        fields: { n: { type: 'number' } },
        seal,
      },
    });
    const log = new Log({ engine: memoryEngine(), door, shapes });
    let clock = 0;
    const prism = new Prism({
      schema,
      store: log,
      access: { may: () => true },
      hash: (t) => sha256Hex(new TextEncoder().encode(t)),
      now: () => (clock += 1),
      authentic: () => true,
    });
    const add = (n: number) => clientOf(prism, 'ana').reading.create({ data: { entity: 'p1', n } });
    await add(2);
    await add(4);
    const sql = new Sql({ log, engine: stand(), tables: TABLES, schema });
    const q = 'select avg(n) a from r';
    const open = await sql.ask(q, { under: 'december' });
    if (open.kind !== 'deferral' || open.needs !== 'close') throw new Error('expected a deferral');
    expect(open).toMatchObject({ why: 'december is not closed yet', awaits: 'close:december' });
    await prism.commit('ana', open.proposal);
    expect(await sql.ask(q, { under: 'december' })).toMatchObject({ kind: 'deferral' });
    await prism.commit('bina', open.proposal);
    await add(600);
    expect(await sql.ask(q, { under: 'december' })).toMatchObject({
      standing: 'settled',
      rows: [{ a: 3 }],
      under: { subject: 'close:december' },
    });
    expect(await sql.ask(q, { asHeld: true })).toMatchObject({
      rows: [{ a: 202 }],
      cut: { size: 3 },
    });
    expect(await sql.ask(q, { asHeld: true, asOf: 1 })).toMatchObject({
      rows: [{ a: 2 }],
      cut: { size: 1 },
    });

    // The latest version of each entity, of what the close covers.
    const latest = { ...TABLES, r: { ...(TABLES['r'] as Table), frontier: 'head' } } as const;
    const reports = new Sql({ log, engine: stand(), tables: latest, schema });
    expect(await reports.ask(q, { under: 'december' })).toMatchObject({ rows: [{ a: 4 }] });
    expect(await reports.ask(q, { asHeld: true })).toMatchObject({ rows: [{ a: 600 }] });

    // A device that has the close and not all it names.
    const remote = memoryRemote();
    const other = new Log({ engine: memoryEngine(), door });
    const some = (await log.scan({})).filter((r) => r.stamp !== 1);
    await other.append(some);
    const there = new Sql({ log: other, engine: stand(), tables: TABLES, schema });
    expect(await there.ask(q, { under: 'december' })).toMatchObject({
      needs: 'records',
      missing: [expect.any(String)],
    });
    await log.push(remote);
    await other.pull(remote);
    expect(await there.ask(q, { under: 'december' })).toMatchObject({ rows: [{ a: 3 }] });
  });
});

/** What a reader has who does as `Came` says. */
async function take(follow: Following, have: SqlRow[]): Promise<{ rows: SqlRow[]; came: Came }> {
  const came = await follow.next();
  const { anew, keys, rows } = came;
  if (anew) return { rows: [...rows], came };
  const name = (x: SqlRow): string => JSON.stringify(keys?.map((k) => x[k]));
  const moved = new Set(rows.map(name));
  return { rows: [...(keys ? have.filter((x) => !moved.has(name(x))) : have), ...rows], came };
}

describe('a followed question', () => {
  it('comes to what asking again gives, however the records come', async () => {
    const r = mulberry32(33);
    for (const q of FREE)
      for (let run = 0; run < 6; run++) {
        const log = await logOf(draw(r), shapes);
        const sql = new Sql({ log, engine: stand(), tables: TABLES });
        const follow = await sql.follow(q);
        let rows: SqlRow[] = [];
        for (let step = 0; step < 4; step++) {
          if (step > 0) for (const x of draw(r).slice(0, 8)) await log.append([x]);
          if (step === 2) await log.cut('reading@1');
          const now = await take(follow, rows);
          expect(now.came.anew || step > 0).toBe(true);
          rows = now.rows;
          const asked = await sql.ask(q);
          if (asked.kind !== 'response') throw new Error(q);
          expect([q, text(rows)]).toEqual([q, text(asked.rows)]);
          expect([q, (await follow.next()).rows]).toEqual([q, []]);
        }
      }
  }, 60_000);

  it('reads only what came, with what it is joined to', async () => {
    const engine = stand();
    const { runSubstrait } = engine as Required<PlanEngine>;
    const read: number[] = [];
    const counting: PlanEngine = {
      ...engine,
      runSubstrait: (tables, plan) => {
        read.push(Object.values(tables).reduce((n, t) => n + t.rows.length, 0));
        return runSubstrait(tables, plan);
      },
    };
    const reading = (id: string, n: number): Rec => ({
      ...recordOf(0),
      concept: 'reading@1',
      refs: [],
      id,
      body: { n },
    });
    const note = (id: string, target: string): Rec => ({
      ...reading(id, 0),
      concept: 'note@1',
      refs: [{ role: 'about', target }],
      body: { q: 'p1' },
    });
    const log = await logOf([
      note('a', 'x9'),
      note('b', 'x1'),
      ...Array.from({ length: 50 }, (_, i) => reading(`y${i}`, 3)),
    ]);
    const sql = new Sql({ log, engine: counting, tables: TABLES });
    const follow = await sql.follow('select r.id, s.q from r join s on r.id = s.about where n > 1');
    expect(await follow.next()).toMatchObject({ anew: true, rows: [], keys: null });
    read.length = 0;
    await log.append([reading('x9', 3)]);
    expect(await follow.next()).toMatchObject({ anew: false, rows: [{ id: 'x9', q: 'p1' }] });
    expect(read).toEqual([3]);
    expect(await follow.next()).toMatchObject({ anew: false, rows: [] });
    expect(read).toEqual([3]);
    // Both sides new at once: the pair comes once.
    await log.append([reading('x8', 3), note('c', 'x8')]);
    expect((await follow.next()).rows).toEqual([{ id: 'x8', q: 'p1' }]);
    const totals = await sql.follow('select count(*) c from r');
    expect(await totals.next()).toMatchObject({ keys: [], rows: [{ c: 52 }] });
    await log.append([reading('x7', 0)]);
    expect(await totals.next()).toMatchObject({ anew: false, keys: [], rows: [{ c: 53 }] });
    await expect(sql.follow(NOT_FREE[0] as string)).rejects.toThrow('only an answer that stays');
  });
});

describe('redaction', () => {
  const ana = signerOf(sha256Bytes(new TextEncoder().encode('ana')));
  /** Seals the records, which point at each other by the ids they get. */
  const sealedOf = async (records: readonly Rec[], size = 5) => {
    const log = await SealedLog.open({
      content: anything,
      engine: memoryEngine(),
      vault: memoryVault(),
      signer: ana,
      door,
      shapes,
    });
    const ids = new Map<string, string>();
    const add = async (more: readonly Rec[]) => {
      const inOrder = [...more].sort((a, b) => a.refs.length - b.refs.length);
      for (let i = 0; i < inOrder.length;) {
        const some = inOrder
          .slice(i, i + size)
          .filter((r, _, [first]) => r.concept === first?.concept);
        i += some.length;
        const got = await log.append(
          some.map(({ id: _, author: __, ...r }) => ({
            ...r,
            refs: r.refs.map((x) => ({ ...x, target: ids.get(x.target) ?? x.target })),
          })),
        );
        some.forEach((r, j) => ids.set(r.id, got[j] as string));
      }
    };
    await add(records);
    return { log, ids, add };
  };
  const by = { stamp: 99 };
  const sqlOver = (log: SealedLog | Log) => new Sql({ log, engine: stand(), tables: TABLES });

  it('takes back nothing it does not name, whatever free SQL is asked', async () => {
    const r = mulberry32(21);
    let named = 0;
    for (const q of FREE)
      for (let run = 0; run < 6; run++) {
        const [first, second] = [draw(r), draw(r)];
        const later = second.filter((x) => !first.some((y) => y.id === x.id));
        const { log, ids, add } = await sealedOf(first);
        const sql = sqlOver(log);
        const before = await sql.ask(q);
        const old = await log.scan({});
        const gone = first.filter(() => r() < 0.3).map((x) => ids.get(x.id) as string);
        await log.redact(gone, by);
        await add(later);
        const after = await sql.ask(q);
        if (before.kind !== 'response' || after.kind !== 'response') throw new Error(q);
        if (after.standing !== 'settled' || before.standing !== 'settled') throw new Error(q);
        expect(before.redacted).toEqual([]);

        // What the first answer would have been without the records the second one names.
        const out = new Set(after.redacted);
        expect([...out].every((id) => gone.includes(id))).toBe(true);
        const without = await sqlOver(await logOf(old.filter((x) => !out.has(x.id)))).ask(q);
        if (without.kind !== 'response') throw new Error(q);
        expect([q, grows(without.rows, after.rows, after.ways)]).toEqual([q, true]);
        if (out.size === 0) expect(grows(before.rows, after.rows, after.ways)).toBe(true);
        named += out.size;
        // Nothing kept from before the redaction is used after it.
        const fresh = await sqlOver(log).ask(q);
        expect([q, fresh.kind === 'response' && text(fresh.rows)]).toEqual([q, text(after.rows)]);
      }
    expect(named).toBeGreaterThan(100);
  }, 30_000);

  it('has a followed question begin anew, without what is gone', async () => {
    const r = mulberry32(5);
    for (const q of FREE) {
      const { log, ids, add } = await sealedOf(draw(r));
      const sql = sqlOver(log);
      const follow = await sql.follow(q);
      let { rows } = await take(follow, []);
      const gone = [...ids.values()].filter(() => r() < 0.3);
      await log.redact(gone, by);
      await add(draw(r).filter((x) => !ids.has(x.id)));
      const now = await take(follow, rows);
      rows = now.rows;
      if (gone.length > 0) expect(now.came.anew).toBe(true);
      const asked = await sql.ask(q);
      if (asked.kind !== 'response') throw new Error(q);
      expect([q, text(rows)]).toEqual([q, text(asked.rows)]);
      expect(now.came.redacted).toEqual(asked.redacted);
    }
  }, 30_000);

  it('reads what a search found as a table, and is only as sure as the search was', async () => {
    const records = [0, 1, 2, 3].map((i) => ({
      ...recordOf(i),
      id: `h${i}`,
      concept: 'reading@1',
      refs: [],
      body: { n: i, v: [i, 1] },
    }));
    const log = await logOf(records);
    const sql = sqlOver(log);
    const [join = '', only = '', none = ''] = GIVEN;
    const v = { concept: 'reading@1', path: 'v', to: [2, 1] };
    const near = { hits: await within(log, { ...v, distance: 1 }) };
    const top = { hits: await nearest(log, { ...v, k: 1 }) };
    const answer = await sql.ask(join, { given: near });
    expect(answer).toMatchObject({ standing: 'settled', ways: { id: 'fixed', d: 'fixed' } });
    expect(answer.kind === 'response' && text(answer.rows)).toEqual([
      '{"id":"h2","n":2,"d":0}',
      '{"id":"h3","n":3,"d":1}',
    ]);
    expect(await sql.ask(only, { given: near })).toMatchObject({ rows: [{}, {}, {}] });
    // Kept plans and answers do not mix one search with another.
    expect(await sql.ask(only, { given: top, asHeld: true })).toMatchObject({
      standing: 'as-held',
      rows: [{ id: 'h2' }],
    });
    expect(await sql.ask(only, { given: top })).toMatchObject({ kind: 'refusal' });
    expect(await sql.ask(none, { given: near })).toMatchObject({ kind: 'deferral' });
    expect(await sql.ask(none, { given: near, asHeld: true })).toMatchObject({
      rows: [{ id: 'h0' }],
    });
    expect(await sql.ask(join, { given: near, under: 'x' })).toMatchObject({ kind: 'refusal' });
    await expect(sql.ask(only)).rejects.toThrow();
    await expect(sql.ask(only, { given: { r: near.hits } })).rejects.toThrow('a table already');
    const lost = { hits: { ...near.hits, redacted: ['gone'] } };
    expect(await sql.ask(join, { given: lost })).toMatchObject({ redacted: ['gone'] });
  });

  it('leaves an answer about which records exist as it was', async () => {
    const records = Array.from({ length: 20 }, (_, i) => recordOf(i));
    const { log, ids } = await sealedOf(records);
    const sql = sqlOver(log);
    for (const q of [
      'select count(*) c from r',
      'select id from r where id in (select about from s)',
    ]) {
      const before = await sql.ask(q);
      await log.redact([...ids.values()].slice(0, 9), by);
      const after = await sql.ask(q);
      expect(after).toMatchObject({ standing: 'settled', redacted: [] });
      if (before.kind !== 'response' || after.kind !== 'response') throw new Error(q);
      expect(text(after.rows)).toEqual(text(before.rows));
    }
    const read = await sql.ask('select distinct e from r');
    if (read.kind !== 'response') throw new Error('expected an answer');
    expect(read.redacted.length).toBeGreaterThan(0);
    expect(read.rows.map((x) => x['e'])).not.toContain('');
  });

  it('ends an exact answer under a close, and a missing key delays it', async () => {
    const schema = defineSchema({
      reading: {
        concept: {
          version: 1,
          metatype: 'organisational',
          name: 'reading',
          archetype: 'numerical',
        },
        fields: { n: { type: 'number' } },
        seal: { kind: 'quorum', parties: [ana.author], need: 1 },
      },
    });
    const q = 'select avg(n) a from r';
    const { log, ids } = await sealedOf(
      [2, 4].map((n) => ({
        ...recordOf(0),
        id: `x${n}`,
        concept: 'reading@1',
        refs: [],
        body: { n },
      })),
    );
    const open = await new Sql({ log, engine: stand(), tables: TABLES, schema }).ask(q);
    if (open.kind !== 'deferral' || open.needs !== 'close') throw new Error('expected a deferral');
    const signed = await new Prism({
      schema,
      store: log.store,
      access: { may: () => true },
      hash: (t) => sha256Hex(new TextEncoder().encode(t)),
      now: () => 50,
      authentic: () => true,
    }).commit(ana.author, open.proposal);
    expect(signed).toMatchObject({ kind: 'effect' });
    await expect(log.store.append([recordOf(0)])).rejects.toThrow('is added sealed');
    const [close] = await log.store.scan({ concepts: ['commitment@1'] });
    const forged = { ...(close as Rec), author: 'bina' };
    await expect(log.store.append([forged])).rejects.toThrow('its own author');
    const under = { under: open.proposal.name };
    const ask = (l: SealedLog) =>
      new Sql({ log: l, engine: stand(), tables: TABLES, schema }).ask(q, under);
    expect(await ask(log)).toMatchObject({ standing: 'settled', rows: [{ a: 3 }] });

    const { log: other } = await sealedOf([]);
    const remote = memoryRemote();
    await log.push(remote);
    await other.pull(remote);
    expect(await ask(other)).toMatchObject({ needs: 'keys', missing: [...ids.values()].sort() });
    await other.accept(await log.keys([...ids.values()]));
    expect(await ask(other)).toMatchObject({ rows: [{ a: 3 }] });
    await log.redact([ids.get('x2') as string], by);
    expect(await ask(log)).toMatchObject({ kind: 'refusal' });
  });

  it('is named by the other reads, and brings no old version back', async () => {
    const at = (id: string, stamp: number, n: number, ...targets: string[]): Rec => ({
      id,
      concept: 'reading@1',
      author: 'ana',
      stamp,
      entity: 'p1',
      refs: targets.map((target) => ({ role: 'supersedes', target })),
      body: { n },
    });
    const { log, ids } = await sealedOf([at('a', 1, 5), at('b', 2, 7, 'a')], 1);
    const b = ids.get('b') as string;
    const q = { concept: 'reading@1', entity: 'p1' };
    const series = { ...q, path: 'n', every: 10 };
    expect((await heads(log, q)).value.map((x) => x.id)).toEqual([b]);
    await log.redact([b], by);
    expect(await heads(log, q)).toMatchObject({ value: [], redacted: [b] });
    expect(await versions(log, q)).toMatchObject({ value: [{ id: ids.get('a') }], redacted: [b] });
    expect(await containing(log, 'reading@1', { n: 7 })).toMatchObject({
      value: [],
      redacted: [b],
    });
    expect(await buckets(log, series)).toMatchObject({
      value: [{ count: 1, greatest: 5 }],
      redacted: [b],
    });
    expect((await buckets(log, { ...series, to: 1 })).redacted).toEqual([]);
    expect(await means(log, series)).toMatchObject({ value: [{ mean: 5 }], redacted: [b] });
  });
});

describe('other modes', () => {
  const rec = (id: string, body: unknown, more: Partial<Rec> = {}): Rec => ({
    id,
    concept: 'c@1',
    author: 'ana',
    stamp: 0,
    entity: 'e',
    refs: [],
    body,
    ...more,
  });
  /** The same records in plain tiles, in packed ones, and in packed ones after a cut. */
  const layouts = async (records: readonly Rec[], shape: Shapes[string]): Promise<Log[]> => {
    const cut = await logOf([...records].reverse(), { 'c@1': shape }, 5);
    await cut.cut('c@1');
    return [await logOf(records), await logOf(records, { 'c@1': shape }), cut];
  };

  it('JSON: finds what holds a pattern', async () => {
    const records = [
      rec('a', { tags: ['x', 'y'], at: { n: 1, m: 2 } }),
      rec('b', { tags: ['y'], at: { n: 1 } }),
      rec('c', { tags: 'x', at: { n: '1' } }),
      rec('d', [{ tags: 'x' }, 3]),
      rec('f', { 'at.n': 1 }),
    ];
    for (const log of await layouts(records, { 'at.n': 'int' })) {
      const ids = async (p: Parameters<typeof containing>[2]) =>
        (await containing(log, 'c@1', p)).value.map((r) => r.id).sort();
      expect(await ids({ at: { n: 1 } })).toEqual(['a', 'b']);
      expect(await ids({ tags: ['x'] })).toEqual(['a']);
      expect(await ids({ at: { n: 1 }, tags: ['x'] })).toEqual(['a']);
      expect(await ids([3])).toEqual(['d']);
      expect(await ids({ 'at.n': 1 })).toEqual(['f']);
      expect(await ids({})).toEqual(['a', 'b', 'c', 'f']);
    }
  });

  it('JSON: looks only at rows that can match, and finds what reading every row finds', async () => {
    const r = mulberry32(3);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
    const plain = [0, 1, -0, '1', 'x', '', true, false, null];
    const value = (): Json =>
      pick<() => Json>([
        () => pick(plain),
        () => pick(plain),
        () => [pick(plain), pick(plain), pick(plain)],
        () => [{ n: pick(plain) }, [pick(plain)]],
        () => ({ n: pick(plain), m: [pick(plain)] }),
        () => [],
        () => ({}),
      ])();
    const body = (): Json =>
      Object.fromEntries(
        ['a', 'b', 'n.a', '@id'].flatMap((k) => (r() < 0.6 ? [[k, value()]] : [])),
      );
    const records = Array.from({ length: 300 }, (_, i) =>
      rec(`j${i}`, body(), { stamp: i, entity: pick(['e', 'f', 'g']) }),
    );
    const patterns = [...Array.from({ length: 150 }, body), 1, [1], ['x'], {}];
    for (const log of await layouts(records, { a: 'int', 'b.n': 'text' })) {
      for (const where of patterns) {
        const want = records.filter((x) => holds(x.body, where));
        const got = await containing(log, 'c@1', where);
        expect(got.value.map((x) => x.id).sort()).toEqual(want.map((x) => x.id).sort());
        const f = { where, entity: ['g', 'e', 'g'], from: 50, to: 250 };
        const ids = [...rowsIn(await among(log, 'c@1', f))].map(([tile, at]) => tile.ids[at]);
        expect(ids.sort()).toEqual(
          want
            .filter((x) => x.entity !== 'f' && x.stamp >= 50 && x.stamp <= 250)
            .map((x) => x.id)
            .sort(),
        );
      }
      // By the index on disk or by every tile, an entity's records are the same.
      const few = [
        rec('few1', { a: 1 }, { entity: 'h', stamp: 9 }),
        rec('few2', 2, { entity: 'h' }),
      ];
      await log.append(few);
      expect((await log.partsAbout('c@1', ['h', 'none']))?.length).toBeGreaterThan(0);
      expect(await log.partsAbout('c@1', ['e'])).toBeNull();
      const about = async (f: Among) =>
        [...rowsIn(await among(log, 'c@1', f))].map(([tile, at]) => tile.ids[at]).sort();
      expect(await about({ entity: 'h' })).toEqual(['few1', 'few2']);
      expect(await about({ entity: 'h', from: 5 })).toEqual(['few1']);
      expect(await about({ entity: 'h', where: { a: 1 } })).toEqual(['few1']);
      expect(await about({ entity: 'none' })).toEqual([]);
      // Rows that another tile gives are not proposed.
      for (const { tile, rows } of await log.parts(['c@1'])) {
        const some = rows.filter((at) => at % 3 !== 1);
        const e = proposed({ tile, rows: some }, [], new Set(['e']));
        expect(e).toEqual(some.filter((at) => tile.entities[at] === 'e'));
      }
    }
  });

  it('vectors: within a distance is settled, the nearest are as held', async () => {
    const r = mulberry32(1);
    const vectors = Array.from({ length: 200 }, () => [r(), r(), r()].map(Math.fround));
    const records = vectors.map((v, i) =>
      rec(`v${String(i).padStart(3, '0')}`, { v }, { stamp: i }),
    );
    const to = [0.5, 0.5, 0.5];
    const far = (v: number[]) => Math.hypot(...v.map((x, i) => x - (to[i] as number)));
    const want = records
      .map((x, i) => ({ id: x.id, distance: far(vectors[i] as number[]) }))
      .sort((a, b) => a.distance - b.distance);
    records.push(rec('short', { v: [1] }), rec('zero', { v: [0, 0, 0] }), rec('none', { v: 'x' }));
    const cuts = new Set<string>();
    for (const log of await layouts(records, { v: { cells: 'f32', size: 3 } })) {
      const top = await nearest(log, { concept: 'c@1', path: 'v', to, k: 7 });
      expect(top.value.map((h) => h.id)).toEqual(want.slice(0, 7).map((h) => h.id));
      cuts.add(JSON.stringify(top.cut));
      const near = await within(log, { concept: 'c@1', path: 'v', to, distance: 0.3 });
      expect(near.value.map((h) => h.id)).toEqual(
        want.filter((h) => h.distance <= 0.3).map((h) => h.id),
      );
      const all = await within(log, {
        concept: 'c@1',
        path: 'v',
        to,
        metric: 'cosine',
        distance: 2,
      });
      expect(all.value).toHaveLength(200);
    }
    expect(cuts.size).toBe(1);
  });

  it('vectors: a quick search measures the likely ones, and all of them when they are few', async () => {
    const r = mulberry32(7);
    const size = 24;
    const some = (n: number) => Array.from({ length: n }, () => Math.fround(r() - 0.5));
    const middles = Array.from({ length: 20 }, () => some(size));
    const near = () => {
      const m = middles[Math.floor(r() * 20)] as number[];
      return some(size).map((x, i) => Math.fround((m[i] as number) + x / 2));
    };
    const records = Array.from({ length: 3000 }, (_, i) =>
      rec(`v${i}`, { v: near() }, { stamp: i }),
    );
    // One of only zeros, one of another length, and one that a packed column cannot hold.
    const to = near();
    records.push(rec('zero', { v: some(size).map(() => 0) }), rec('short', { v: [1] }));
    records.push(rec('loose', { v: to.map((x) => x * 1.0000001) }));
    for (const log of await layouts(records, { v: { cells: 'f32', size } })) {
      for (const metric of ['l2', 'cosine', 'dot'] as const) {
        const q = { concept: 'c@1', path: 'v', metric, k: 10 };
        let found = 0;
        for (let i = 0; i < 20; i++) {
          const ask = { ...q, to: i === 0 ? to : near() };
          const exact = await nearest(log, ask);
          const quick = await nearest(log, { ...ask, measure: 300 });
          expect(quick.standing).toBe('as-held');
          expect(quick.cut).toEqual(exact.cut);
          expect(quick.value).toHaveLength(10);
          if (i === 0 && metric !== 'dot') expect(quick.value[0]).toEqual(exact.value[0]);
          const ids = new Set(exact.value.map((h) => h.id));
          found += quick.value.filter((h) => ids.has(h.id)).length;
          if (i === 0) expect(await nearest(log, { ...ask, measure: 5000 })).toEqual(exact);
        }
        expect(found / 200).toBeGreaterThan(0.95);
      }
    }
    await expect(
      nearest(await logOf([]), { concept: 'c@1', path: 'v', to, k: 1, measure: 0 }),
    ).rejects.toThrow('measure');
  });

  it('arrays: joins blocks, counts what is missing, and never picks between two values', async () => {
    const block = (id: string, y: number, x: number, more = 0) =>
      rec(id, { y, x, v: [0, 1, 2, 3].map((i) => (y + (i >> 1)) * 10 + x + (i & 1) + more) });
    const grid = {
      concept: 'c@1',
      axes: [
        { path: 'y', size: 2 },
        { path: 'x', size: 2 },
      ],
      cells: 'v',
    };
    const records = [block('a', 0, 0), block('b', 0, 2), block('c', 2, 0), block('z', 90, 90)];
    const shape = { y: 'int', x: 'int', v: { cells: 'i32', size: 4 } } as const;
    for (const log of await layouts(records, shape)) {
      const { value } = await slice(log, grid, [
        [0, 3],
        [1, 4],
      ]);
      expect(value.shape).toEqual([3, 3]);
      expect([...value.data]).toEqual([1, 2, 3, 11, 12, 13, 21, NaN, NaN]);
      expect(value.missing).toBe(2);
      expect(value.contested).toEqual([]);
      await log.append([block('b2', 0, 2, 5), block('a2', 0, 0)]);
      const after = (
        await slice(log, grid, [
          [0, 3],
          [1, 4],
        ])
      ).value;
      expect([...after.data]).toEqual([1, NaN, NaN, 11, NaN, NaN, 21, NaN, NaN]);
      expect(after).toMatchObject({ missing: 2, contested: [['b', 'b2']] });
    }
  });

  it('time series: bounds are settled, a mean is as held', async () => {
    const records = Array.from({ length: 50 }, (_, i) =>
      rec(`t${i}`, { n: (i * 7) % 10 }, { stamp: i - 10, entity: i % 2 ? 'odd' : 'even' }),
    );
    for (const log of await layouts(records, { n: 'int' })) {
      const s = { concept: 'c@1', path: 'n', every: 20 };
      expect((await buckets(log, s)).value.map((b) => [b.at, b.count])).toEqual([
        [-20, 10],
        [0, 20],
        [20, 20],
      ]);
      const part = await means(log, { ...s, from: 0, to: 19, entity: 'odd' });
      expect(part.value).toEqual([{ at: 0, count: 10, least: 1, greatest: 9, mean: 5 }]);
      expect(part.cut.size).toBe(10);
    }
  });

  it('time series: windows, gaps, percentiles and local days', async () => {
    const at = [1, 2, 3, 4, 41, 42];
    const records = at.map((t, i) => rec(`w${i}`, { n: [4, 1, 3, 2, 10, 20][i] }, { stamp: t }));
    for (const log of await layouts(records, { n: 'int' })) {
      const s = { concept: 'c@1', path: 'n', every: 10, percentiles: [50, 75, 100] };
      const full = await windows(log, s);
      expect(full.standing).toBe('as-held');
      expect(full.value).toMatchObject([
        { at: 0, count: 4, sum: 10, mean: 2.5, first: 4, last: 2, least: 1, greatest: 4 },
        { at: 40, count: 2, mean: 15, deviation: 5, percentiles: { 50: 10, 75: 20, 100: 20 } },
      ]);
      expect(full.value[0]).toMatchObject({ percentiles: { 50: 2, 75: 3, 100: 4 } });
      const filled = async (gaps: 'show' | 'previous' | 'linear') =>
        (await windows(log, { ...s, gaps })).value.flatMap((w) =>
          'filled' in w ? [w.filled] : [],
        );
      expect(await filled('show')).toEqual([null, null, null]);
      expect(await filled('previous')).toEqual([2.5, 2.5, 2.5]);
      expect(await filled('linear')).toEqual([5.625, 8.75, 11.875]);
      // Local time is 7 ahead, so what is stamped 3 falls at the start of the next day.
      const days = await buckets(log, { ...s, offset: 7 });
      expect(days.value.map((b) => [b.at, b.count])).toEqual([
        [-7, 2],
        [3, 2],
        [33, 2],
      ]);
      await expect(windows(log, { ...s, percentiles: [0] })).rejects.toThrow('percentile');
      await expect(windows(log, { ...s, every: 1e-6, gaps: 'show' })).rejects.toThrow('too many');
    }
  });

  it('time series: the latest, changes, moving means and matching agree with a plain reading', async () => {
    const r = mulberry32(9);
    const made = (name: string) =>
      Array.from({ length: 60 }, (_, i) => ({
        id: `${name}${String(i).padStart(2, '0')}`,
        at: gen.int(0, 99)(r),
        entity: gen.pick(['a', 'b'])(r),
        value: gen.int(0, 9)(r),
      })).sort((x, y) => x.at - y.at || (x.id < y.id ? -1 : 1));
    const [xs, ys] = [made('x'), made('y')];
    const records = [...xs, ...ys].map((p) =>
      rec(p.id, p.id.startsWith('x') ? { n: p.value } : { m: p.value }, {
        stamp: p.at,
        entity: p.entity,
      }),
    );
    // What superseded x00 may be stamped later than what is asked about.
    records.push(rec('fix', {}, { stamp: 500, refs: [{ role: 'supersedes', target: 'x00' }] }));
    const n = { concept: 'c@1', path: 'n' };
    for (const log of await layouts(records, { n: 'int' })) {
      expect((await points(log, n)).value).toEqual(xs);
      for (const current of [false, true]) {
        const all = xs.filter((x) => !current || x.id !== 'x00');
        const q = { ...n, current };
        const of = (e: string) => all.filter((x) => x.entity === e);
        expect((await latest(log, { ...q, to: 50 })).value).toEqual(
          ['a', 'b'].map((e) =>
            of(e)
              .filter((x) => x.at <= 50)
              .at(-1),
          ),
        );
        const steps = (await changes(log, { ...q, per: 10 })).value;
        expect(steps).toHaveLength(all.length - 2);
        for (const c of steps) {
          const mine = of(c.entity);
          const before = mine[mine.findIndex((x) => x.id === c.id) - 1];
          expect(c.before).toEqual(before);
          expect(c.change).toBe(c.value - c.before.value);
          expect(c.rate).toBe(c.at === c.before.at ? null : (c.change * 10) / (c.at - c.before.at));
        }
        // Read from the middle, a moving mean still counts what came just before.
        for (const m of (await moving(log, { ...q, over: 20, from: 40 })).value) {
          const mine = of(m.entity);
          const near = mine
            .slice(0, mine.findIndex((x) => x.id === m.id) + 1)
            .filter((x) => x.at > m.at - 20);
          expect(m.at).toBeGreaterThanOrEqual(40);
          expect(m.count).toBe(near.length);
          expect(m.mean).toBeCloseTo(near.reduce((t, x) => t + x.value, 0) / near.length, 9);
        }
        const pairs = await matched(log, { left: q, right: { ...n, path: 'm' }, most: 10 });
        expect(pairs.value.map((p) => p.left)).toEqual(all);
        for (const { left, right } of pairs.value)
          expect(right).toEqual(
            ys
              .filter((y) => y.entity === left.entity && y.at <= left.at && left.at - y.at <= 10)
              .at(-1) ?? null,
          );
      }
    }
  });

  it('versions: all of them are settled, the heads are as held', async () => {
    const after = (...targets: string[]) => ({
      refs: targets.map((target) => ({ role: 'supersedes', target })),
    });
    const records = [
      rec('v1', 1, { stamp: 1 }),
      rec('v2', 2, { stamp: 2, ...after('v1') }),
      rec('v3', 3, { stamp: 3, ...after('v1') }),
      rec('v4', 4, { stamp: 9, ...after('v2', 'v3') }),
      rec('other', 0, { entity: 'f' }),
    ];
    for (const log of await layouts(records, {})) {
      const q = { concept: 'c@1', entity: 'e' };
      const ids = (x: { value: Rec[] }) => x.value.map((r) => r.id);
      expect(ids(await versions(log, q))).toEqual(['v1', 'v2', 'v3', 'v4']);
      expect(ids(await heads(log, q))).toEqual(['v4']);
      expect(ids(await heads(log, { ...q, asOf: 3 }))).toEqual(['v2', 'v3']);
    }
  });
});

describe('Parquet', () => {
  it('begins and ends as a Parquet file does, and names a file by its tile and columns', async () => {
    const bytes = parquetOf([['a', 'int']], [[1], [null]]);
    const magic = (b: Uint8Array) => new TextDecoder().decode(b);
    expect([magic(bytes.subarray(0, 4)), magic(bytes.subarray(-4))]).toEqual(['PAR1', 'PAR1']);
    const table = TABLES['r'] as (typeof TABLES)[string];
    const log = await logOf(
      Array.from({ length: 12 }, (_, i) => recordOf(i)),
      shapes,
      6,
    );
    const files = await parquetFiles(log, table);
    expect(files).toHaveLength(2);
    expect(await parquetFiles(log, table, new Set(files.map((f) => f.name)))).toEqual([]);
  });

  it('reads a tile that another device laid out in another way', () => {
    const records = [recordOf(0)];
    const a = decodeTile(encodeTile(records).bytes);
    const b = decodeTile(encodeTile(records, shapes['reading@1']).bytes);
    expect(a.record(0)).toEqual(b.record(0));
  });
});
