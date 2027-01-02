/** What an entity's records come to, kept between reads, is what all of them come to read anew, whatever came and in any order. */
import { sha256Bytes } from '@cosys/crypto';
import { mulberry32, product, versioned, type Archetype } from '@cosys/meta';
import { describe, expect, it, vi } from 'vitest';

import {
  memoryEngine,
  memoryRemote,
  memoryVault,
  PenLog,
  signerOf,
  type Draft,
  type SealedLog,
} from '../../src/index.ts';
import { carriesOn, mergedBy } from '../../src/kernel/archetypes.ts';
import { mergedFits, Values } from '../../src/user/merged.ts';
import { newestOf } from '../../src/user/newest.ts';
import plans from './plans.json';
import { Sql, type PlanEngine } from '../../src/user/sql.ts';
import { only, type Table } from '../../src/user/table.ts';

const opened = (name: string): Promise<SealedLog> =>
  PenLog.open({
    engine: memoryEngine(),
    vault: memoryVault(),
    signer: signerOf(sha256Bytes(new TextEncoder().encode(name))),
    door: () => null,
    content: (_concept, x) => x,
  });
const CONCEPTS: Readonly<Record<string, Archetype>> = {
  'tally@1': product({ n: 'monoidal', tags: 'algebraic', who: 'ephemeral' }),
  'offer@1': product({ n: 'least', open: 'any', fair: 'every', best: 'ranked' }),
  'level@1': product({ n: 'numerical' }),
};
const ENTITIES = ['a', 'b', 'c'];

const anew = async (log: SealedLog, concept: string, entity: string): Promise<unknown> => {
  const all = await log.scan({ concepts: [concept], entities: [entity] });
  const inOrder = [...all].sort((a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : 1));
  return mergedBy(
    CONCEPTS[concept] as Archetype,
    inOrder.map((r) => r.body),
  );
};

describe('what the records of an entity come to', () => {
  it('has once what was written while it was read', async () => {
    const log = await opened('ana');
    const draft = (n: number): Draft => ({
      ...{ concept: 'tally@1', entity: 'a', stamp: n, refs: [] },
      body: { n, tags: [], who: 'x' },
    });
    await log.append([draft(1)]);
    const scan = vi.spyOn(log, 'scan').mockImplementationOnce(async (s) => {
      await log.append([draft(10)]);
      return log.scan(s);
    });
    const ask = () => newestOf(log).merged('tally@1', 'a', CONCEPTS['tally@1'] as Archetype);
    expect((await ask()).value).toMatchObject({ n: 11 });
    expect((await ask()).value).toMatchObject({ n: 11 });
    expect(scan).toHaveBeenCalled();
  });

  it('is the same as read anew, whatever came', async () => {
    const seen = { some: 0, several: 0, redacted: 0 };
    for (let seed = 1; seed <= 10; seed++) {
      const random = mulberry32(seed);
      const below = (n: number): number => Math.floor(random() * n);
      const pick = <T>(all: readonly T[]): T => all[below(all.length)] as T;
      const logs = [await opened('ana'), await opened('bo'), await opened('cy')];
      const between = memoryRemote();
      const made: { id: string; who: number }[] = [];
      const draft = (stamp: number): Draft => {
        const concept = pick(Object.keys(CONCEPTS));
        const n = pick([0.1, 0.2, 3, -4, 1e15]);
        const body = {
          'tally@1': { n, tags: [pick(['x', 'y', 'z'])], who: stamp },
          'offer@1': { n, open: below(3) === 0, fair: below(6) > 0, best: { rank: below(4), n } },
          'level@1': { n },
        }[concept];
        return { concept, stamp: stamp - below(6), entity: pick(ENTITIES), refs: [], body };
      };
      for (let step = 10; step < 70; step++) {
        const who = below(3);
        const log = logs[who] as SealedLog;
        const own = made.filter((x) => x.who === who).map((x) => x.id);
        const what = below(10);
        if (what < 5) {
          const ids = await log.append(Array.from({ length: 1 + below(3) }, () => draft(step)));
          made.push(...ids.map((id) => ({ id, who })));
        } else if (what === 5 && own.length > 0) await log.redact([pick(own)], { stamp: step });
        else if (what === 6)
          await (logs[below(3)] as SealedLog).accept(await log.keys(own.filter(() => below(2))));
        else if (what === 7) await log.cut(pick(Object.keys(CONCEPTS)));
        else if (what === 8) await log.push(between);
        else await log.pull(between);
        for (const one of logs)
          for (const concept of Object.keys(CONCEPTS)) {
            // Some are asked for after every step, and the others after several.
            if (concept !== 'offer@1' && below(3) > 0) continue;
            for (const entity of ENTITIES) {
              const archetype = CONCEPTS[concept] as Archetype;
              const { value, redacted, point } = await newestOf(one).merged(
                concept,
                entity,
                archetype,
              );
              expect(value).toEqual(await anew(one, concept, entity));
              expect(point).toBe(await one.point());
              if (value !== null) seen.some++;
              if (JSON.stringify(value).includes(',')) seen.several++;
              if (redacted.length > 0) seen.redacted++;
            }
          }
      }
    }
    for (const n of Object.values(seen)) expect(n).toBeGreaterThan(100);
  }, 60_000);

  it('is brought up to date without a look at the records before, and is nobody else’s to change', async () => {
    const log = await opened('ana');
    const tally = (stamp: number): Draft => ({
      ...{ concept: 'tally@1', stamp, entity: 'a', refs: [] },
      body: { n: 1, tags: [`t${stamp % 3}`] },
    });
    await log.append(Array.from({ length: 40 }, (_, i) => tally(i)));
    const ask = async () =>
      (await newestOf(log).merged('tally@1', 'a', CONCEPTS['tally@1'] as Archetype)).value as {
        n: number;
        tags: string[];
      };
    const first = await ask();
    expect(first).toEqual({ n: 40, tags: ['t0', 't1', 't2'] });
    first.tags.push('mine');
    const [id] = await log.append([tally(40)]);
    const scan = vi.spyOn(log, 'scan');
    expect(await ask()).toEqual({ n: 41, tags: ['t0', 't1', 't2'] });
    expect(await ask()).toEqual({ n: 41, tags: ['t0', 't1', 't2'] });
    for (const [asked] of scan.mock.calls) {
      expect(asked.entities).toBeUndefined();
      expect([...(asked.ids ?? []), ...(asked.targets ?? [])]).toEqual([id]);
    }
  });

  it('can stand in the place of the records it came from, where the archetype says so', () => {
    const bodies = [1, 2, 3].map((n) => ({ n: n / 10, tags: [n, 1], who: n }));
    const a = CONCEPTS['tally@1'] as Archetype;
    for (const at of [1, 2])
      expect(mergedBy(a, [mergedBy(a, bodies.slice(0, at)), ...bodies.slice(at)])).toEqual(
        mergedBy(a, bodies),
      );
    expect(Object.values(CONCEPTS).map(carriesOn)).toEqual([true, true, false]);
  });
});

describe('a table of what records come to', () => {
  const table: Table = {
    concept: 'offer@1',
    merged: CONCEPTS['offer@1'] as Archetype,
    columns: {
      entity: { path: '@entity', type: 'text' },
      n: { path: 'n', type: 'real' },
      open: { path: 'open', type: 'bool' },
      best: { path: 'best.rank', type: 'int' },
    },
  };

  it('has the rows that reading anew gives, whatever came between two questions', async () => {
    const random = mulberry32(7);
    const below = (n: number): number => Math.floor(random() * n);
    let joined = 0;
    for (const concept of ['offer@1', 'tally@1'] as const) {
      const log = await opened('ana');
      const of = CONCEPTS[concept] as Archetype;
      const values = new Values({ ...table, concept, merged: of });
      const ids: string[] = [];
      for (let step = 10; step < 60; step++) {
        const what = below(8);
        if (what === 0 && ids.length > 0)
          await log.redact([ids[below(ids.length)] as string], { stamp: step });
        else if (what === 1) await log.cut(concept);
        else {
          const body = { n: below(9) / 10, open: below(4) === 0, best: { rank: below(5) } };
          const draft = { concept, stamp: step - below(4), refs: [], body };
          const fits = concept === 'offer@1' ? draft : { ...draft, body: { n: body.n } };
          ids.push(...(await log.append([{ ...fits, entity: ENTITIES[below(3)] as string }])));
        }
        // Now and then as of a stamp, as SQL asks it.
        const upTo = below(4) === 0 ? step - 5 : Infinity;
        const parts = (await log.parts([concept])).map((p) =>
          only(p, (at) => (p.tile.stamps[at] as number) <= upTo),
        );
        const rows = [...values.of(parts)].sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1));
        const wanted = new Values({ ...table, concept, merged: of }).of(parts);
        expect(rows).toEqual([...wanted].sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)));
        if (upTo === Infinity)
          for (const [entity, n] of rows)
            expect(((await anew(log, concept, entity as string)) as { n: number }).n).toBe(n);
        joined += rows.length;
      }
    }
    expect(joined).toBeGreaterThan(150);
  });

  it('is never settled, and says why', async () => {
    const log = await opened('ana');
    const offer = (stamp: number, n: number): Draft => ({
      ...{ concept: 'offer@1', stamp, entity: 'a', refs: [], body: { n, open: n < 3 } },
    });
    await log.append([offer(1, 5), offer(2, 4)]);
    const engine: PlanEngine = {
      produceSubstrait: async (_, sql) =>
        new Uint8Array(Buffer.from((plans as Record<string, string>)[sql] as string, 'base64')),
      runSubstrait: async (tables) =>
        (tables['r']?.rows ?? []).map(([id, n]) => ({ id, n }) as never),
    };
    const sql = new Sql({
      ...{ log, engine },
      tables: {
        r: {
          ...table,
          columns: { id: { path: '@entity', type: 'text' }, n: { path: 'n', type: 'int' } },
        },
      },
    });
    const q = 'select id, n from r where n >= 2';
    expect(await sql.ask(q)).toMatchObject({
      kind: 'deferral',
      why: 'a later record can change what one in r comes to',
    });
    expect(await sql.ask(q, { asHeld: true })).toMatchObject({
      ...{ standing: 'as-held', rows: [{ id: 'a', n: 4 }], cut: { size: 2 } },
    });
    await log.append([offer(3, 3)]);
    expect(await sql.ask(q, { asHeld: true })).toMatchObject({ rows: [{ id: 'a', n: 3 }] });
    expect(await sql.ask(q, { asHeld: true, asOf: 1 })).toMatchObject({
      rows: [{ id: 'a', n: 5 }],
    });
    expect(await sql.derive(q)).toMatchObject({ kind: 'refusal' });
  });

  it('names the field of a record that its archetype does not fit', async () => {
    const log = await opened('ana');
    const order = (stamp: number, body: object): Draft => ({
      ...{ concept: 'order@1', stamp, entity: 'a', refs: [], body },
    });
    await log.append([order(1, { buyer: 'ana', rupees: 5, sold: false })]);
    const of = async (merged: NonNullable<Table['merged']>) => {
      const columns: Table['columns'] = { rupees: { path: 'rupees', type: 'int' } };
      const values = new Values({ concept: 'order@1', merged, columns });
      return values.of(await log.parts(['order@1']));
    };
    const parts = { rupees: 'least', sold: 'any' } as const;
    await expect(of(product(parts))).rejects.toThrow(
      'order@1 cannot be merged so: buyer is not a part of the archetype',
    );
    await expect(of(product({ ...parts, buyer: 'least' }))).rejects.toThrow('buyer is joined by');
    await expect(of('ranked')).rejects.toThrow('no number in rank');
    expect(await of(product({ ...parts, buyer: 'ephemeral' }))).toEqual([[5]]);
    expect(() => mergedBy(product(parts), [{ toString: 1 }])).toThrow('toString is not a part');
  });

  it('refuses what no such table can say', () => {
    const made = (more: Partial<Table>) => () => new Values({ ...table, ...more });
    const fits = (more: Partial<Table>) => () => mergedFits('t', { ...table, ...more });
    expect(made({})).not.toThrow();
    expect(fits({})).not.toThrow();
    expect(fits({ frontier: 'head' })).toThrow('no frontier');
    expect(fits({ each: { kind: 'links' } })).toThrow('no each');
    expect(fits({ merged: versioned('categorical') })).toThrow('the latest');
    expect(fits({ columns: { id: { path: '@id', type: 'text' } } })).toThrow('no @id');
  });
});
