import { gen, mulberry32, type Gen } from '@cosys/meta';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';

import { engineOf } from './engine.test-util.ts';
import { readGen, recordGen, schema } from './fixture.test-util.ts';
import { OPS, openApi, operationsOf, statusOf, type Outcome, type Request } from '../src/index.ts';

const document = openApi(schema, { title: 'fixture', version: '1' });
const ajv = new Ajv2020({ strict: true, strictRequired: false, allowUnionTypes: true });
ajv.addVocabulary(Object.keys(document));
ajv.addSchema(document, 'api');
const at = (...path: string[]): string =>
  `api#/${path.map((p) => encodeURIComponent(p.replaceAll('~', '~0').replaceAll('/', '~1'))).join('/')}`;
const takes = (id: string, args: unknown): boolean =>
  ajv.validate(at('components', 'schemas', id), args) as boolean;

/** Whether an outcome is one the document describes for its operation and status. */
function described(q: { op: string; concept: string }, o: Outcome): boolean {
  const path = `/${q.concept}/${q.op}`;
  const { responses } = document.paths[path]?.post as { responses: Record<string, unknown> };
  const status = Object.hasOwn(responses, String(statusOf(o))) ? String(statusOf(o)) : 'default';
  const json = ['content', 'application/json', 'schema'];
  const answer: unknown = JSON.parse(JSON.stringify(o));
  return ajv.validate(at('paths', path, 'post', 'responses', status, ...json), answer) as boolean;
}

const VALUES: readonly unknown[] = [
  null,
  true,
  false,
  -1,
  0,
  2,
  1.5,
  '',
  'home',
  'x',
  [],
  ['x'],
  [1, 'x'],
  {},
  { id: 'x' },
  { equals: 'x' },
  { gte: 1 },
  { isSet: true },
  { some: {} },
  { connect: { id: 'x' } },
  { AND: [] },
  { NOT: {} },
];
const KEYS = [
  ...['where', 'data', 'select', 'include', 'orderBy', 'take', 'by', '_count', '_sum', '_avg'],
  ...['asOf', 'versions', 'under', 'asHeld', 'id', 'entity', 'stamp', 'alsoReplaces', 'connect'],
  ...['value', 'drift', 'place', 'name', 'text', 'slot', 'change', 'person', 'readings', 'about'],
  ...['AND', 'OR', 'NOT', 'some', 'every', 'equals', 'in', 'lt', 'contains', 'isSet', 'odd'],
];

/** Changes one place in a JSON value: a key put in, taken out or renamed, or a value replaced. */
const bent =
  (x: unknown): Gen<unknown> =>
  (r) => {
    const entries = typeof x === 'object' && x !== null ? Object.entries(x) : [];
    if (entries.length > 0 && r() < 0.7) {
      const [k, v] = gen.pick(entries)(r);
      const next = bent(v)(r);
      return Array.isArray(x)
        ? x.map((e: unknown, i) => (String(i) === k ? next : e))
        : { ...Object.fromEntries(entries), [k]: next };
    }
    if (typeof x === 'object' && x !== null && !Array.isArray(x) && r() < 0.7) {
      const without = Object.fromEntries(entries.filter(() => r() < 0.7));
      return r() < 0.3 ? without : { ...x, [gen.pick(KEYS)(r)]: gen.pick(VALUES)(r) };
    }
    return gen.pick(VALUES)(r);
  };

const OTHERS: readonly Request[] = [
  { op: 'create', concept: 'person', args: { data: { entity: 'e:1', name: 'a' } } },
  {
    op: 'create',
    concept: 'reading',
    args: { data: { entity: 'e:1', value: 1, place: 'home', person: { connect: { id: 'x' } } } },
  },
  { op: 'create', concept: 'stock', args: { data: { entity: 'e:1', change: -1 } } },
  {
    op: 'update',
    concept: 'person',
    args: { where: { id: 'x', alsoReplaces: ['y'] }, data: { name: 'b' } },
  },
  {
    op: 'updateMany',
    concept: 'person',
    args: { where: { name: { startsWith: 'a' } }, data: { name: 'b' }, asHeld: true },
  },
  {
    op: 'upsert',
    concept: 'note',
    args: {
      where: { entity: 'e:1' },
      create: { text: 'a', about: { connect: { id: 'x' } } },
      update: { text: 'b' },
    },
  },
  {
    op: 'aggregate',
    concept: 'stock',
    args: { where: { entity: 'e:1' }, _count: true, _sum: { change: true } },
  },
  { op: 'groupBy', concept: 'stock', args: { by: ['author'], _max: { change: true } } },
  { op: 'delete', concept: 'booking', args: { where: { id: 'x' } } },
  { op: 'delete', concept: 'person', args: { where: { id: 'x' }, request: 'y' } },
  { op: 'findUnique', concept: 'booking', args: { where: { slot: 'nine' } } },
  { op: 'findUnique', concept: 'person', args: { where: { id: 'x' }, asHeld: true } },
];

describe('operations', () => {
  it('leaves out what a concept does not allow', () => {
    const ids = operationsOf(schema).map((o) => o.id);
    expect(ids).toContain('person.update');
    for (const op of ['update', 'updateMany', 'upsert']) expect(ids).not.toContain(`reading.${op}`);
    expect(ids).not.toContain('stock.delete');
    expect(ids).toHaveLength(Object.keys(schema).length * (OPS.length - 4) + 3 * 3 + 2);
    expect(Object.keys(document.paths)).toEqual(operationsOf(schema).map((o) => o.path));
  });

  it('gives JSON schemas that take exactly the arguments the engine takes', async () => {
    const seen = { taken: 0, refused: 0 };
    for (let seed = 1; seed <= 6000; seed += 1) {
      const r = mulberry32(seed);
      const from = r() < 0.6 ? readGen(r) : gen.pick(OTHERS)(r);
      let args: unknown = from.args;
      for (let n = gen.int(0, 3)(r); n > 0; n -= 1) args = bent(args)(r);
      const { op, concept } = from;
      const o = await engineOf().run('ana', { op, concept, args });
      const engine = !(o.kind === 'refusal' && o.code === 'bad-request');
      seen[engine ? 'taken' : 'refused'] += 1;
      expect(takes(`${concept}.${op}`, args), JSON.stringify([concept, op, args, o])).toBe(engine);
    }
    expect(seen.taken).toBeGreaterThan(1000);
    expect(seen.refused).toBeGreaterThan(1000);
  });

  it.each<[string, unknown, boolean]>([
    ['person.groupBy', { by: [], _count: true }, false],
    ['person.groupBy', { by: ['name', 'name'], _count: true }, false],
    ['person.groupBy', { by: ['name'] }, false],
    ['person.findMany', { orderBy: [{ name: 'asc', id: 'asc' }] }, false],
    ['person.findMany', { orderBy: [{ name: 'asc' }, { id: 'desc' }] }, true],
    ['person.findMany', { take: 0 }, false],
    ['person.findMany', { asOf: 1.5 }, false],
    ['person.findMany', { under: 'day 1', asHeld: true }, false],
    ['person.findMany', { under: 'day 1', asHeld: false }, true],
    ['person.findMany', { select: {} }, false],
    ['booking.findUnique', { where: { id: 'x', slot: 'a' } }, false],
    ['stock.aggregate', { where: { entity: 'e' }, _sum: { change: true }, asOf: 1 }, false],
    ['stock.aggregate', { where: { entity: 'e' }, _sum: { change: true }, under: 'd' }, false],
    ['stock.aggregate', { where: { entity: 'e', id: 'x' }, _sum: { change: true } }, false],
    ['stock.aggregate', { where: { entity: 'e' }, _sum: { change: true } }, true],
    ['stock.groupBy', { by: ['entity'], _sum: { change: true } }, false],
    ['reading.create', { data: { entity: 'e', value: -1, place: 'home' } }, false],
  ])('%s %j', async (id, args, ok) => {
    const [concept, op] = id.split('.');
    const o = await engineOf().run('ana', { op, concept, args });
    expect(!(o.kind === 'refusal' && o.code === 'bad-request')).toBe(ok);
    expect(takes(id, args)).toBe(ok);
  });

  it('keeps the depth bound', async () => {
    const nest = (n: number): object => (n === 0 ? {} : { NOT: nest(n - 1) });
    const link = (n: number): object =>
      n === 1 ? { person: true } : { person: { include: { readings: { include: link(n - 1) } } } };
    for (const args of [nest(3), nest(4)].map((where) => ({ where })))
      expect(takes('reading.findMany', args)).toBe(
        (await engineOf().run('ana', { op: 'findMany', concept: 'reading', args })).kind !==
          'refusal',
      );
    expect(takes('reading.findMany', { where: nest(3) })).toBe(true);
    expect(takes('reading.findMany', { where: nest(4) })).toBe(false);
    expect(takes('reading.findMany', { include: link(2) })).toBe(true);
    expect(takes('reading.findMany', { include: link(3) })).toBe(false);
  });

  it('describes what the engine answers', async () => {
    const kinds = new Set<string>();
    for (let seed = 1; seed <= 1500; seed += 1) {
      const r = mulberry32(seed);
      const e = engineOf();
      await e.admit(Array.from({ length: gen.int(0, 8)(r) }, () => recordGen(r)));
      const q = r() < 0.8 ? readGen(r) : gen.pick(OTHERS)(r);
      const args = q.op === 'findMany' && r() < 0.4 ? { ...q.args, asHeld: true } : q.args;
      const o = await e.run('ana', { ...q, args });
      kinds.add('standing' in o ? o.standing : o.kind);
      expect(described(q, o), JSON.stringify([q, o, ajv.errors])).toBe(true);
    }
    expect([...kinds].sort()).toEqual(['as-held', 'deferral', 'effect', 'refusal', 'settled']);
  });

  it('describes a bounded sum in its order, and a unique value by its choice', async () => {
    const e = engineOf();
    const settle = async (q: { op: string; concept: string; args: unknown }) => {
      const waits = await e.run('ana', q);
      expect(described(q, waits)).toBe(true);
      if (waits.kind !== 'deferral' || waits.needs === 'records' || !waits.proposal)
        throw new Error(JSON.stringify(waits));
      for (const key of ['ana', 'bina']) await e.commit(key, waits.proposal);
      const o = await e.run('ana', q);
      expect(o).toMatchObject({ kind: 'response', standing: 'settled' });
      expect(described(q, o), JSON.stringify([o, ajv.errors])).toBe(true);
    };
    const entity = 'shelf:1';
    await e.run('ana', { op: 'create', concept: 'stock', args: { data: { entity, change: 5 } } });
    await e.run('ana', { op: 'create', concept: 'booking', args: { data: { entity, slot: 'a' } } });
    const args = { where: { entity }, _sum: { change: true } };
    await settle({ op: 'aggregate', concept: 'stock', args });
    await settle({ op: 'findUnique', concept: 'booking', args: { where: { slot: 'a' } } });
  });
});
