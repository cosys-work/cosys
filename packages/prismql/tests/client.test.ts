import { versioned } from '@cosys/meta';
import { expect, expectTypeOf, it } from 'vitest';

import { clientOf, defineSchema, SchemaError, type Bound } from '../src/index.ts';
import { engineOf } from './engine.test-util.ts';
import { schema } from './fixture.test-util.ts';

it('types follow the schema', async () => {
  const db = clientOf(engineOf(), 'ana');
  const { value: asha } = (await db.person.create({ data: { entity: 'e', name: 'a' } })) as {
    value: { id: string };
  };
  await db.reading.create({
    data: { entity: 'e', value: 1, place: 'home', person: { connect: { id: asha.id } } },
  });
  const o = await db.reading.findMany({
    where: { value: { gte: 1 }, person: { some: { name: 'a' } } },
    select: { value: true },
    include: { person: true },
  });
  if (o.kind === 'response') {
    expectTypeOf(o.value[0]!.value).toEqualTypeOf<number>();
    expectTypeOf(o.value[0]!.person!.name).toEqualTypeOf<string>();
    expect(o.value).toHaveLength(1);
    // @ts-expect-error not selected
    void o.value[0]?.place;
  }
  const n = await db.reading.aggregate({ _count: true });
  if (n.kind === 'response') expectTypeOf(n.value._count).toEqualTypeOf<number | Bound>();
  const exact = await db.reading.aggregate({ _count: true, under: 'x' });
  if (exact.kind === 'response') expectTypeOf(exact.value._count).toEqualTypeOf<number>();
  void (() => {
    // @ts-expect-error a reading is never replaced
    void db.reading.update({ where: { id: 'x' }, data: { value: 1 } });
    // @ts-expect-error not one of the places
    void db.reading.create({ data: { entity: 'e', value: 1, place: 'moon' } });
    // @ts-expect-error a slot is unique, a person's name is not
    void db.person.findUnique({ where: { name: 'x' } });
    void db.booking.findUnique({ where: { slot: 'x' } });
  });
  expect(Object.keys(db.reading)).not.toContain('update');
  expect(Object.keys(db.person)).toContain('delete');
});

it('a schema that could give two answers is refused', () => {
  const { booking, stock, reading } = schema;
  const bad =
    (m: object): (() => unknown) =>
    () =>
      defineSchema({ x: m } as never);
  expect(bad({ ...booking, seal: { kind: 'quorum', parties: ['a', 'b'], need: 1 } })).toThrow(
    /more than half/,
  );
  expect(bad({ ...booking, seal: undefined })).toThrow(/needs a seal rule/);
  expect(bad({ ...booking, seal: { kind: 'lease', lessee: 'a', from: 0, until: 1 } })).toThrow(
    SchemaError,
  );
  expect(
    bad({ ...stock, concept: { ...stock.concept, archetype: versioned('monoidal') } }),
  ).toThrow(/new entry/);
  expect(bad({ ...schema.draft, update: true })).toThrow(/versioned/);
  expect(bad({ ...schema.draft, update: undefined })).toThrow(/versioned/);
  expect(bad({ ...reading })).toThrow(/names person/);
  expect(bad({ ...booking, fields: { slot: { type: 'string' }, id: { type: 'string' } } })).toThrow(
    /cannot name/,
  );
});
