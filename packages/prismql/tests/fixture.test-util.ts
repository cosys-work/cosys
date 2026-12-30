import { createHash } from 'node:crypto';

import {
  gen,
  versioned,
  type Archetype,
  type ArchetypeName,
  type Gen,
  type Rec,
} from '@cosys/meta';

import { defineSchema, deletionRequest, type Request } from '../src/index.ts';

const concept = <const A extends Archetype | ArchetypeName>(
  name: string,
  archetype: A,
  roles: string[] = [],
) => ({ name, version: 1, metatype: 'organisational', archetype, roles }) as const;
const kept = versioned('categorical');
const seal = { kind: 'quorum', parties: ['ana', 'bina', 'chandra'], need: 2 } as const;

export const schema = defineSchema({
  person: {
    concept: concept('person', kept),
    fields: { name: { type: 'string' } },
    relations: { readings: { kind: 'many', concept: 'reading', role: 'person' } },
    delete: 'deletionRequest',
    seal,
  },
  reading: {
    concept: concept('reading', 'numerical', ['person']),
    fields: {
      value: { type: 'number', min: 0 },
      drift: { type: 'number', optional: true },
      place: { type: 'string', oneOf: ['home', 'clinic'] },
    },
    relations: {
      person: { kind: 'one', concept: 'person', role: 'person' },
      notes: { kind: 'many', concept: 'note', role: 'about' },
    },
    seal,
  },
  note: {
    concept: concept('note', kept, ['about']),
    fields: { text: { type: 'string' } },
    relations: { about: { kind: 'one', concept: 'reading', role: 'about' } },
    seal,
  },
  booking: {
    concept: concept('booking', 'categorical'),
    fields: { slot: { type: 'string' } },
    unique: ['slot'],
    delete: true,
    seal,
  },
  stock: {
    concept: concept('stock', 'monoidal'),
    fields: { change: { type: 'number' } },
    bound: { field: 'change', min: 0 },
    seal,
  },
  deletionRequest: { ...deletionRequest, seal },
  /** Replaceable, with no one to settle it. */
  draft: {
    concept: concept('draft', kept),
    fields: { text: { type: 'string' } },
  },
});

export const hash = (text: string): string =>
  createHash('sha256').update(text).digest('hex').slice(0, 16);

const PEOPLE = ['p1', 'p2', 'p3'];
/**
 * Records drawn small, so links, replacements and ties are common. A person's id is fixed by name,
 * so readings and later versions can name one that has not arrived.
 */
export const recordGen: Gen<Rec> = (r) => {
  const pick = <T>(xs: readonly T[]): T => gen.pick(xs)(r);
  const base = { author: pick(['ana', 'bina']), stamp: gen.int(1, 4)(r) };
  const make = (c: string, entity: string, refs: Rec['refs'], body: unknown): Rec => {
    const content = { ...base, concept: c, entity, refs, body };
    return { id: hash(JSON.stringify(content)), ...content };
  };
  const p = pick(PEOPLE);
  const what = r();
  if (what < 0.3)
    return { ...make('person@1', `e:${p}`, [], { name: p }), id: p, author: 'ana', stamp: 1 };
  if (what < 0.45)
    return make('person@1', `e:${p}`, [{ role: 'supersedes', target: p }], { name: `${p}+` });
  if (what < 0.52) {
    // One that answers a request which may not have come, one of another person, or none at all.
    const answers = r() < 0.8 ? [{ role: 'answers', target: `ask:${pick(PEOPLE)}` }] : [];
    return make('person@1', `e:${p}`, [{ role: 'retracts', target: p }, ...answers], null);
  }
  if (what < 0.57) {
    // It lists the person, asks for everything, or says neither. The id is fixed, so what it says follows from the name.
    const asks = { p1: ['p1'], p2: ['*'], p3: [] }[p] as string[];
    const refs = asks.map((target) => ({ role: 'asks', target }));
    const ask = make('deletion-request@1', `e:${p}`, refs, { basis: 'legal', reason: 'asked' });
    return { ...ask, id: `ask:${p}`, author: 'ana', stamp: 1 };
  }
  const refs = r() < 0.8 ? [{ role: 'person', target: p }] : [];
  const body = {
    value: gen.int(0, 3)(r),
    place: pick(['home', 'clinic']),
    ...(r() < 0.5 ? { drift: gen.int(-2, 2)(r) } : {}),
  };
  return make('reading@1', `e:${p}`, refs, body);
};

const whereGen =
  (model: 'person' | 'reading', depth: number): Gen<object> =>
  (r) => {
    const pick = <T>(xs: readonly T[]): T => gen.pick(xs)(r);
    const sub = (m: 'person' | 'reading'): object => whereGen(m, depth - 1)(r);
    const what = depth === 0 ? r() * 0.4 : r();
    if (what < 0.1) return {};
    if (what < 0.4)
      return pick<object>(
        model === 'person'
          ? [
              { name: 'p1' },
              { name: { startsWith: 'p' } },
              { entity: { in: ['e:p1', 'e:p2'] } },
              { entity: 'e:p1' },
            ]
          : [
              { value: { gte: 2 } },
              { place: { not: 'home' } },
              { drift: { lt: 1 } },
              { entity: 'e:p1' },
            ],
      );
    if (what < 0.5) return { NOT: sub(model) };
    if (what < 0.6) return { OR: [sub(model), sub(model)] };
    if (what < 0.7) return { AND: [sub(model), sub(model)] };
    const [relation, other] =
      model === 'person' ? (['readings', 'reading'] as const) : (['person', 'person'] as const);
    return { [relation]: { [pick(['some', 'some', 'none', 'every'])]: sub(other) } };
  };

/** Reads over `person` and `reading`, monotone and not. */
export const readGen: Gen<Request> = (r) => {
  const model = gen.pick(['person', 'reading'] as const)(r);
  const read = {
    where: whereGen(model, 2)(r),
    ...(r() < 0.6 ? { versions: 'all' } : {}),
    ...(r() < 0.2 ? { asOf: gen.int(1, 4)(r) } : {}),
  };
  const what = r();
  if (what < 0.5) {
    const include =
      model === 'person'
        ? { readings: { include: { person: true } } }
        : { person: { include: { readings: true } } };
    return {
      op: 'findMany',
      concept: model,
      args: {
        ...read,
        ...(r() < 0.5 ? { include } : {}),
        ...(r() < 0.3 ? { orderBy: [{ entity: 'desc' }] } : {}),
        ...(r() < 0.15 ? { take: gen.int(1, 2)(r) } : {}),
      },
    } as Request;
  }
  const aggregates = {
    _count: true,
    ...(model === 'reading' && r() < 0.7
      ? {
          [gen.pick(['_sum', '_min', '_max', '_avg'])(r)]: {
            [gen.pick(['value', 'value', 'drift'])(r)]: true,
          },
        }
      : {}),
  };
  return what < 0.8
    ? ({ op: 'aggregate', concept: model, args: { ...read, ...aggregates } } as Request)
    : ({
        op: 'groupBy',
        concept: model,
        args: { ...read, ...aggregates, by: ['entity'] },
      } as Request);
};
