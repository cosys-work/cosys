import { beforeAll, expect, expectTypeOf, it } from 'vitest';

import { engineOf } from '../engine.test-util.ts';
import { schema } from '../fixture.test-util.ts';
import { clientOf, requestOf, syntaxOf, type Bound, type Outcome } from '../../src/index.ts';

const engine = engineOf();
const ana = clientOf(engine, 'ana');
const say = syntaxOf(engine, 'ana');
let asha = '';

beforeAll(async () => {
  const made = await ana.person.create({ data: { entity: 'p:1', name: 'Asha' } });
  if (made.kind !== 'effect') throw new Error(made.reason);
  asha = made.value.id;
  const person = { connect: { id: asha } };
  await ana.reading.create({ data: { entity: 'p:1', value: 110, place: 'home', person } });
  await ana.reading.create({
    data: { entity: 'p:1', value: 190, place: 'home', drift: 2, person },
  });
  await ana.reading.create({ data: { entity: 'p:2', value: 95, place: 'clinic', drift: -1 } });
});

/** The value of an answer. Fails the test on anything else. */
function value<O extends Outcome>(o: O): Extract<O, { value: unknown }>['value'] {
  if (!('value' in o)) throw new Error(JSON.stringify(o));
  return o.value as never;
}
const why = async (o: Promise<Outcome>): Promise<string> => {
  const x = await o;
  return x.kind === 'refusal' ? x.reason : `no refusal: ${JSON.stringify(x)}`;
};

it('Prisma', async () => {
  const high = value(
    await say.prisma({
      reading: {
        findMany: {
          where: { value: { gte: 180 }, person: { name: 'Asha' } },
          select: { value: true, person: { select: { name: true } } },
        },
      },
    }),
  );
  expect(high).toMatchObject([{ value: 190, person: { name: 'Asha' } }]);
  expect(high[0]).not.toHaveProperty('place');
  expect(high[0]?.person).not.toHaveProperty('entity');
  expectTypeOf(high[0]!.value).toEqualTypeOf<number>();
  expectTypeOf(high[0]!.person!.name).toEqualTypeOf<string>();
  // @ts-expect-error not selected
  void high[0]!.place;
  // @ts-expect-error not selected
  void high[0]!.person!.entity;

  const none = value(await say.prisma({ reading: { findMany: { where: { drift: null } } } }));
  expect(none.map((r) => r.value)).toEqual([110]);
  expectTypeOf(none[0]!.place).toEqualTypeOf<'home' | 'clinic'>();

  const count = value(await say.prisma({ reading: { count: { where: { place: 'home' } } } }));
  expect(count).toEqual({ atLeast: 2 });
  expectTypeOf(count).toEqualTypeOf<number | Bound>();

  const least = await say.prisma({ reading: { findFirst: { orderBy: { value: 'asc' } } } });
  expect(least).toMatchObject({ kind: 'deferral', needs: 'close' });
  const held = await say.prisma(
    { reading: { findFirst: { orderBy: { value: 'asc' } } } },
    { asHeld: true },
  );
  expect(held).toMatchObject({ standing: 'as-held', value: { value: 95 } });

  const alone = await say.prisma(
    { reading: { findMany: { where: { person: { is: null } } } } },
    { asHeld: true },
  );
  expect(value(alone).map((r) => r.value)).toEqual([95]);

  const about = { connect: { id: high[0]!.id } };
  const made = await say.prisma({
    note: { create: { data: { entity: 'p:1', text: 'fine', about } } },
  });
  expect(made).toMatchObject({ kind: 'effect', value: { text: 'fine' } });
});

it('Drizzle, as db.query takes it', async () => {
  const rows = value(
    await say.drizzle({
      reading: {
        findMany: {
          columns: { value: true },
          where: { OR: [{ value: { gt: 150 } }, { place: 'clinic' }] },
          with: { person: { columns: { entity: false } } },
        },
      },
    }),
  );
  expect(rows.map((r) => [r.value, r.person?.name])).toEqual([
    [190, 'Asha'],
    [95, undefined],
  ]);
  expect(rows[0]!.person).not.toHaveProperty('entity');
  expectTypeOf(rows[0]!.person!.name).toEqualTypeOf<string>();
  // @ts-expect-error left out
  void rows[0]!.person!.entity;
  // @ts-expect-error not among the columns
  void rows[0]!.place;

  const linked = value(
    await say.drizzle({
      reading: { findMany: { where: { person: true }, columns: { value: true } } },
    }),
  );
  expect(linked.map((r) => r.value)).toEqual([110, 190]);
  expectTypeOf(linked[0]!.value).toEqualTypeOf<number>();
});

it('Drizzle, for what the builder asks', async () => {
  const rows = value(
    await say.drizzle({
      reading: {
        select: {
          fields: { glucose: 'value', off: 'drift' },
          where: { value: { gte: 100 }, entity: 'p:1' },
        },
      },
    }),
  );
  expect(rows).toEqual([
    { glucose: 110, off: null },
    { glucose: 190, off: 2 },
  ]);
  expectTypeOf(rows).toEqualTypeOf<{ glucose: number; off: number | null }[]>();

  const places = value(
    await say.drizzle({
      reading: {
        select: {
          fields: { at: 'place', n: { count: true }, top: { max: 'value' } },
          groupBy: ['place'],
        },
      },
    }),
  );
  expect(places).toEqual([
    { at: 'clinic', n: { atLeast: 1 }, top: { atLeast: 95 } },
    { at: 'home', n: { atLeast: 2 }, top: { atLeast: 190 } },
  ]);
  expectTypeOf(places[0]!.at).toEqualTypeOf<'home' | 'clinic'>();
  expectTypeOf(places[0]!.n).toEqualTypeOf<number | Bound>();

  const mean = await say.drizzle(
    { reading: { select: { fields: { mean: { avg: 'value' } } } } },
    { asHeld: true },
  );
  expect(value(mean)[0]!.mean).toBeCloseTo(131.67, 1);
  expectTypeOf(value(mean)[0]!.mean).toEqualTypeOf<number | null>();

  expect(
    value(await say.drizzle({ reading: { $count: { where: { value: { gt: 100 } } } } })),
  ).toEqual({
    atLeast: 2,
  });
  const two = await say.drizzle(
    { reading: { select: { orderBy: [{ value: 'desc' }], limit: 2 } } },
    { asHeld: true },
  );
  expect(value(two).map((r) => r.value)).toEqual([190, 110]);
});

it('Drizzle writes append', async () => {
  const made = await say.drizzle({
    draft: { insert: { values: { entity: 'd', text: 'one' } } },
  });
  if (made.kind !== 'effect') throw new Error(made.reason);
  expectTypeOf(made.value.text).toEqualTypeOf<string>();
  const next = await say.drizzle({
    draft: { update: { set: { text: 'two' }, where: { id: made.value.id } } },
  });
  expect(next).toMatchObject({ kind: 'effect', value: { text: 'two' } });
  const rows = await ana.draft.findMany({ versions: 'all' });
  expect(value(rows)).toHaveLength(2);
});

it('a missing value is neither equal nor different, as in SQL', async () => {
  const values = async (where: object): Promise<unknown> => {
    const { request, answer } = requestOf(schema, 'drizzle', { reading: { select: { where } } });
    const o = value(await engine.run('ana', request));
    return (answer(o) as { value: number }[]).map((r) => r.value);
  };
  expect(await values({ drift: { ne: 2 } })).toEqual([95]);
  expect(await values({ NOT: { drift: 2 } })).toEqual([95]);
  expect(await values({ NOT: { drift: { gte: 2 } } })).toEqual([95]);
  expect(await values({ NOT: { OR: [{ drift: 2 }, { value: 0 }] } })).toEqual([95]);
  expect(await values({ NOT: { AND: [{ drift: 2 }, { value: 0 }] } })).toEqual([110, 190, 95]);
  expect(await values({ NOT: { drift: { in: [2] } } })).toEqual([95]);
  expect(await values({ drift: { isNull: true } })).toEqual([110]);
  expect(await values({ NOT: { drift: { isNull: true } } })).toEqual([190, 95]);
  expect(await values({ place: { like: 'h%' } })).toEqual([110, 190]);
  expect(await values({ place: { notLike: '%om%' } })).toEqual([95]);
  expect(await values({ value: { gte: 100, lte: 150 } })).toEqual([110]);
  await expect(values({ place: { like: 'h_me' } })).rejects.toThrow(/start and its end/);
});

it('what the schema does not have is refused, by the types and when run', async () => {
  // @ts-expect-error no such field
  const q0 = say.prisma({ reading: { findMany: { where: { glucos: 1 } } } });
  expect(await why(q0)).toMatch(/glucos/);
  // @ts-expect-error a number field
  const q1 = say.prisma({ reading: { count: { where: { value: { gte: 'x' } } } } });
  expect(await why(q1)).toMatch(/number/);
  // @ts-expect-error no such operator
  const q2 = say.drizzle({ reading: { findMany: { where: { value: { atLeast: 1 } } } } });
  expect(await why(q2)).toMatch(/atLeast/);
  // @ts-expect-error a number field
  const q3 = say.drizzle({ reading: { select: { where: { value: { gte: 'x' } } } } });
  expect(await why(q3)).toMatch(/number/);
  // @ts-expect-error another concept's column
  const q4 = say.drizzle({ reading: { select: { fields: { a: 'change' } } } });
  expect(await why(q4)).toMatch(/change is no field/);
  // @ts-expect-error readings are never replaced
  const q5 = say.drizzle({ reading: { update: { set: { value: 1 }, where: { id: 'x' } } } });
  expect(await why(q5)).toMatch(/not replaced/);
  // @ts-expect-error no such concept
  const q6 = say.prisma({ robot: { findMany: {} } });
  expect(await why(q6)).toMatch(/no concept robot/);
  // @ts-expect-error an unknown key beside a known one
  const q7 = say.prisma({ reading: { findMany: { where: { value: 1 }, skip: 2 } } });
  expect(await why(q7)).toMatch(/skip/);
  // @ts-expect-error two concepts
  const q8 = say.prisma({ reading: { findMany: {} }, person: { findMany: {} } });
  expect(await why(q8)).toMatch(/one concept/);
  // @ts-expect-error entity is missing
  const q9 = say.prisma({ reading: { create: { data: { value: 1, place: 'home' } } } });
  expect(await why(q9)).toMatch(/entity/);
  // @ts-expect-error Prisma is asked in JSON, and never in text
  const q10 = say.prisma('prisma.reading.findMany()');
  expect(await why(q10)).toMatch(/is no object/);
  // @ts-expect-error and so is Drizzle
  const q11 = say.drizzle('db.select().from(reading)');
  expect(await why(q11)).toMatch(/is no object/);
  // @ts-expect-error a value goes into the JSON itself
  const q12 = say.prisma({ reading: { findMany: {} } }, { given: { floor: 1 } });
  expect(await why(q12)).toMatch(/given/);
});

it('either deletes at a request, and at nothing less', async () => {
  const add = async (entity: string) => {
    const made = await ana.person.create({ data: { entity, name: 'Twice' } });
    const ask = {
      data: { entity, basis: 'administrative', reason: 'twice', asks: [value(made).id] },
    } as const;
    return { id: value(made).id, request: value(await ana.deletionRequest.create(ask)).id };
  };
  const [one, two] = [await add('p:8'), await add('p:9')];
  const a = { delete: { where: { id: one.id }, request: one.request } };
  expect((await say.prisma({ person: a })).kind).toBe('effect');
  const b = { delete: { where: { id: { eq: two.id } }, request: two.request } };
  expect((await say.drizzle({ person: b })).kind).toBe('effect');
  // @ts-expect-error it names no request
  const bare = say.prisma({ person: { delete: { where: { id: one.id } } } });
  expect(await why(bare)).toMatch(/names the deletionRequest/);
  // @ts-expect-error it names no request
  const plain = say.drizzle({ person: { delete: { where: { id: two.id } } } });
  expect(await why(plain)).toMatch(/names the deletionRequest/);
});
