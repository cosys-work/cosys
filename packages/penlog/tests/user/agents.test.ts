import { sha256Bytes } from '@cosys/crypto';
import type { Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { Log, MADE_FROM, type Readable } from '../../src/kernel/log.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';
import {
  alike,
  EMBEDDING,
  embeddingShapes,
  embeddingsFor,
  similar,
  type Embedder,
} from '../../src/user/embeddings.ts';
import { Sql } from '../../src/user/sql.ts';
import { agentTools, type Tool, type ToolOptions } from '../../src/user/tools.ts';
import { anything } from '../../src/testing.ts';

const door = (): null => null;
const NOTE = 'note@1';

/** Counts words, one place for each it knows. Texts with the same words are near each other. */
const WORDS = ['pump', 'leak', 'noise', 'filter', 'roof', 'paint'];
const embedder: Embedder & { asked: number } = {
  asked: 0,
  model: 'words-1',
  size: WORDS.length,
  embed: async (texts) => {
    embedder.asked += texts.length;
    return texts.map((t) => WORDS.map((w) => t.split(/\W+/).filter((x) => x === w).length + 0.01));
  },
};
const textOf = (r: Rec): string[] => (r.body as { texts?: string[] }).texts ?? [];

const rec = (id: string, more: Partial<Rec> = {}): Rec => ({
  id,
  concept: NOTE,
  author: 'a',
  stamp: 0,
  entity: 'site:1',
  refs: [],
  body: {},
  ...more,
});
const NOTES: readonly Rec[] = [
  rec('a', { stamp: 1, body: { texts: ['pump leak', 'paint'], open: true } }),
  rec('b', { stamp: 2, entity: 'site:2', body: { texts: ['pump noise noise'], open: false } }),
  rec('c', { stamp: 3, body: { texts: ['roof paint'], open: true } }),
  rec('d', { stamp: 4, body: { texts: [' '] } }),
];
const ids = (xs: readonly { id: string }[]) => xs.map((x) => x.id);

describe('embeddings', () => {
  const plain = async (): Promise<Log> => {
    const log = new Log({ engine: memoryEngine(), door, shapes: embeddingShapes(embedder) });
    await log.append(NOTES);
    let n = 0;
    for (;;) {
      const more = await embeddingsFor(log, { embedder, concept: NOTE, textOf, most: 2 });
      if (more.length === 0) return log;
      await log.append(more.map((r) => ({ ...r, id: `e${n++}`, author: 'a' })));
    }
  };
  const q = { embedder, concept: NOTE };

  it('are made once for each text, and found by what they mean', async () => {
    embedder.asked = 0;
    const log = await plain();
    expect(embedder.asked).toBe(4);
    const top = await similar(log, { ...q, like: 'a leak in the pump', k: 2 });
    expect(top.standing).toBe('as-held');
    expect(top.value.map((h) => [h.id, h.part])).toEqual([
      ['a', 0],
      ['b', 0],
    ]);
    // A record with two texts takes one place.
    expect(ids((await similar(log, { ...q, like: 'paint', k: 9 })).value)).toEqual(['a', 'c', 'b']);
    const near = await alike(log, { ...q, like: 'paint', distance: 0.5 });
    expect(near.standing).toBe('settled');
    expect(near.value.map((h) => [h.id, h.part])).toEqual([
      ['a', 1],
      ['c', 0],
    ]);
  });

  it('are searched among the records that pass, and never across models', async () => {
    const log = await plain();
    const found = async (more: object, k = 9) =>
      ids((await similar(log, { ...q, like: 'pump', k, ...more })).value).sort();
    expect(await found({})).toEqual(['a', 'b', 'c']);
    expect(await found({ entity: 'site:2' })).toEqual(['b']);
    expect(await found({ from: 2 })).toEqual(['b', 'c']);
    expect(await found({ until: 2 })).toEqual(['a', 'b']);
    expect(await found({ where: { open: true } }, 1)).toEqual(['a']);
    expect(await found({ embedder: { ...embedder, model: 'words-2' } })).toEqual([]);
    await expect(similar(log, { ...q, like: [1, 2], k: 1 })).rejects.toThrow('6 numbers');
    const wrong = { ...embedder, model: 'broken', embed: async () => [[1]] };
    await expect(similar(log, { ...q, embedder: wrong, like: 'x', k: 1 })).rejects.toThrow(
      'broken',
    );
  });

  it('go with the record they were made from when it is redacted or moved', async () => {
    const [ana, bina] = ['ana', 'bina'].map((n) =>
      signerOf(sha256Bytes(new TextEncoder().encode(n))),
    ) as [ReturnType<typeof signerOf>, ReturnType<typeof signerOf>];
    const engine = memoryEngine();
    const vault = memoryVault();
    const open = (signer: typeof ana) =>
      SealedLog.open({ content: anything, engine, vault, signer, door });
    const log = await open(ana);
    const [a = '', b = '', c = ''] = await log.append(
      NOTES.slice(0, 3).map(({ id: _, author: __, ...r }) => r),
    );
    const made = await log.append(await embeddingsFor(log, { embedder, concept: NOTE, textOf }));
    expect(made).toHaveLength(4);
    // Another's embedding of the same record is not ana's to redact.
    const [theirs = ''] = await (
      await open(bina)
    ).append([
      {
        concept: EMBEDDING,
        stamp: 1,
        entity: 'site:1',
        refs: [{ role: MADE_FROM, target: a }],
        body: { model: embedder.model, of: NOTE, part: 0, v: [1, 1, 0, 0, 0, 0] },
      },
    ]);
    await log.settle();
    const search = async () => similar(log, { ...q, like: 'pump leak', k: 9 });
    expect(ids((await search()).value)).toEqual([a, b, c]);
    const gone = await log.redact([a], { stamp: 9 });
    expect(gone.left).toEqual([theirs]);
    expect(gone.moved).toHaveLength(3);
    // What is left of it finds nothing, since what it was made from cannot be read.
    const after = await search();
    expect(ids(after.value)).toEqual([b, c]);
    expect(after.redacted).toContain(a);
    const moved = await log.move([b], { stamp: 10, to: bina.author });
    expect(moved.moved).toHaveLength(2);
    expect((await log.handover(moved.moved)).size).toBe(2);
    expect(ids((await search()).value)).toEqual([c]);
  });
});

describe('the tools of an agent', () => {
  const concepts: ToolOptions['concepts'] = {
    'reading@1': {
      about: 'A measurement by a sensor.',
      fields: {
        value: { type: 'number', about: 'What it measured.', unit: 'C' },
        'at.place': { type: 'text', about: 'Where.' },
      },
    },
    [NOTE]: { about: 'A note.', fields: { open: { type: 'boolean', about: 'Still open.' } } },
  };
  const T = Date.UTC(2026, 11, 1);
  const H = 3600e3;
  const reading = (i: number, more: Partial<Rec> = {}): Rec =>
    rec(`r${i}`, {
      concept: 'reading@1',
      stamp: T + i * 6 * H,
      entity: i % 2 ? 'site:1' : 'site:2',
      body: { value: i, at: { place: i < 4 ? 'roof' : 'cellar' }, secret: 'code 7' },
      ...more,
    });
  const log = async (): Promise<Log> => {
    const l = new Log({ engine: memoryEngine(), door });
    await l.append([
      ...Array.from({ length: 8 }, (_, i) => reading(i)),
      reading(9, { id: 'fix', refs: [{ role: 'supersedes', target: 'r7' }] }),
      ...NOTES,
    ]);
    await l.append(
      (await embeddingsFor(l, { embedder, concept: NOTE, textOf })).map((r, i) => ({
        ...r,
        id: `e${i}`,
        author: 'a',
      })),
    );
    return l;
  };
  type Answer = { results: Record<string, unknown>[]; total: number; [k: string]: unknown };
  const asking = (tools: readonly Tool[]) => ({
    ask: async (name: string, input: unknown): Promise<Answer> => {
      const r = await (tools.find((t) => t.name === name) as Tool).call(input);
      expect([r.isError, r.text]).toEqual([false, r.text]);
      return JSON.parse(r.text) as Answer;
    },
    fails: async (name: string, input: unknown): Promise<string> => {
      const r = await (tools.find((t) => t.name === name) as Tool).call(input);
      expect(r.isError).toBe(true);
      return r.text;
    },
  });

  it('answer in times, fields and words, and say whether the answer can change', async () => {
    const { ask } = asking(agentTools({ log: await log(), concepts, embedder, most: 3 }));
    const found = await ask('find_records', {
      concept: 'reading@1',
      where: { 'at.place': 'roof' },
      to: '2026-12-01',
      current: false,
    });
    expect(found).toMatchObject({ total: 4, shortened: expect.stringContaining('newest 3') });
    expect(found.results[0]).toEqual({
      id: 'r3',
      time: '2026-12-01T18:00:00.000Z',
      entity: 'site:1',
      fields: { value: 3, 'at.place': 'roof' },
    });
    expect(found['standing']).toContain('settled');
    const days = await ask('time_series', {
      concept: 'reading@1',
      field: 'value',
      every: '1d',
      percentiles: [50],
    });
    expect(days.results).toMatchObject([
      { from: '2026-12-01T00:00:00.000Z', count: 4, mean: 1.5, percentiles: { 50: 1 } },
      { from: '2026-12-02T00:00:00.000Z', count: 3 },
      { from: '2026-12-03T00:00:00.000Z', count: 1, last: 9 },
    ]);
    expect(days['standing']).toContain('as held');
    const last = await ask('latest_values', { concept: 'reading@1', field: 'value' });
    expect(last.results.map((r) => [r['entity'], r['value']])).toEqual([
      ['site:1', 9],
      ['site:2', 6],
    ]);
    const steps = await ask('value_changes', {
      concept: 'reading@1',
      field: 'value',
      entity: 'site:2',
    });
    expect(steps.results[0]).toMatchObject({ change: 2, change_per_day: 4 });
    const history = await ask('record_history', { concept: 'reading@1', entity: 'site:1' });
    expect(history.results.map((r) => [r['id'], r['current']])).toEqual([
      ['r5', true],
      ['r7', false],
      ['fix', true],
    ]);
    const near = await ask('search_similar', { concept: NOTE, text: 'pump leak', count: 1 });
    expect(near.results).toMatchObject([{ id: 'a', fields: { open: true } }]);
  });

  it('begin days at local midnight', async () => {
    const { ask } = asking(agentTools({ log: await log(), concepts, utcOffset: 120 }));
    const day = { concept: 'reading@1', from: '2026-12-02', to: '2026-12-02' };
    const found = async (more: object) =>
      ids((await ask('find_records', { ...day, ...more })).results as { id: string }[]);
    expect(await found({ current: false })).toEqual(['r7', 'r6', 'r5', 'r4']);
    // `fix` supersedes r7, though it was made a day later.
    expect(await found({})).toEqual(['r6', 'r5', 'r4']);
    const s = await ask('time_series', { ...day, field: 'value', every: '1d' });
    expect(s.results).toMatchObject([{ from: '2026-12-01T22:00:00.000Z' }]);
  });

  it('refuse what does not fit, in words that say what does', async () => {
    const { fails } = asking(agentTools({ log: await log(), concepts, embedder }));
    const c = { concept: 'reading@1' };
    expect(await fails('find_records', undefined)).toContain('needs "concept"');
    expect(await fails('find_records', { concept: EMBEDDING })).toContain('reading@1, note@1');
    expect(await fails('find_records', { ...c, limit: 1 })).toContain('has no "limit"');
    expect(await fails('find_records', { ...c, from: 'yesterday' })).toContain('2026-12-01');
    expect(await fails('find_records', { ...c, from: '2026-02-31' })).toContain('not a date');
    expect(await fails('find_records', { ...c, from: '2026-12-02', to: '2026-12-01' })).toContain(
      'after',
    );
    expect(await fails('find_records', { ...c, where: { secret: 'code 7' } })).toContain(
      'value, at.place',
    );
    expect(await fails('find_records', { ...c, where: { __proto__x: 1 } })).toContain('no field');
    expect(await fails('time_series', { ...c, field: 'at.place', every: '1d' })).toContain(
      'one of value',
    );
    expect(await fails('time_series', { ...c, field: 'value', every: '1 day' })).toContain('1d');
    expect(await fails('latest_values', { concept: NOTE, field: 'open' })).toContain(
      'no number field',
    );
    expect(await fails('search_similar', { concept: NOTE, text: ' ' })).toContain('empty');
  });

  it('show nothing outside the guide, and nothing outside the entity they are tied to', async () => {
    const l = await log();
    const sql = { engine: {} as Sql, tables: 'r' };
    const all = agentTools({ log: l, concepts, embedder, sql });
    const tied = agentTools({ log: l, concepts, embedder, sql, entity: 'site:1' });
    expect(all.map((t) => t.name)).toContain('ask_sql');
    expect(tied.map((t) => t.name)).not.toContain('ask_sql');
    const { ask, fails } = asking(tied);
    const c = { concept: 'reading@1' };
    for (const [name, input] of [
      ['describe_data', {}],
      ['find_records', c],
      ['time_series', { ...c, field: 'value', every: '1d' }],
      ['latest_values', { ...c, field: 'value' }],
      ['value_changes', { ...c, field: 'value' }],
      ['record_history', c],
      ['search_similar', { concept: NOTE, text: 'pump' }],
    ] as const) {
      const text = JSON.stringify(await ask(name, input));
      for (const other of ['site:2', 'secret', 'code 7', '"r2"', '"b"'])
        expect(text).not.toContain(other);
      if (name !== 'describe_data')
        expect(await fails(name, { ...input, entity: 'site:2' })).toContain('has no "entity"');
    }
  });

  it('say what was erased, without a number to an agent tied to one entity', async () => {
    const signer = signerOf(sha256Bytes(new TextEncoder().encode('ana')));
    const l = await SealedLog.open({
      content: anything,
      engine: memoryEngine(),
      vault: memoryVault(),
      signer,
      door,
    });
    const [first = ''] = await l.append(
      [0, 1].map((i) => {
        const { id: _, author: __, ...r } = reading(i);
        return r;
      }),
    );
    await l.redact([first], { stamp: T });
    const missing = async (more: object) =>
      (
        await asking(agentTools({ log: l as Readable, concepts, ...more })).ask('find_records', {
          concept: 'reading@1',
        })
      )['missing'];
    expect(await missing({})).toContain('1 records');
    expect(await missing({ entity: 'site:1' })).not.toMatch(/\d/);
  });

  it('take one select and nothing else', async () => {
    const asked: string[] = [];
    const engine = {
      ask: async (text: string, o: { asHeld: boolean }) => {
        asked.push(text);
        return o.asHeld
          ? {
              kind: 'response',
              standing: 'as-held',
              rows: [{ a: 1 }],
              cut: {},
              redacted: [],
              moved: [],
            }
          : { kind: 'deferral', needs: 'close', why: 'avg() can go up or down' };
      },
    } as unknown as Sql;
    const { ask, fails } = asking(
      agentTools({ log: await log(), concepts, sql: { engine, tables: 'r(id).' } }),
    );
    for (const query of [
      "create external table x stored as csv location '/etc/hosts'",
      'select 1; drop table r',
      'selected',
    ])
      expect(await fails('ask_sql', { query })).toContain('one select');
    expect(asked).toEqual([]);
    const query = 'select avg(value) a from r';
    expect(await fails('ask_sql', { query })).toContain('"as_held"');
    expect((await ask('ask_sql', { query, as_held: true })).results).toEqual([{ a: 1 }]);
  });
});
