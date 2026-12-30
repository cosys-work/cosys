import {
  categorical,
  concept,
  has,
  metatype,
  numerical,
  number,
  one,
  text,
  versioned,
} from '@cosys/meta';
import { expect, it } from 'vitest';

import { clientOf, defineSchema, Engine, memoryStore } from '../src/index.ts';
import { hash } from './fixture.test-util.ts';

const measured = metatype({
  name: 'measured',
  version: 1,
  rules: [has('unit')],
});
const schema = defineSchema({
  person: {
    ...concept({
      ...{
        name: 'person',
        version: 1,
        metatype: 'organisational',
        archetype: versioned(categorical),
      },
      fields: { name: text() },
    }),
    update: true,
  },
  reading: concept({
    ...{
      name: 'reading',
      version: 1,
      metatype: 'medical',
      archetype: numerical,
      kinds: [measured],
    },
    fields: {
      value: number({ min: 0 }),
      unit: text({ oneOf: ['mmol/L', 'mg/dL'] }),
    },
    relations: { person: one('person', 'person') },
  }),
});

it('takes what the builders of @cosys/meta make, with its types', async () => {
  let t = 0;
  const access = { may: () => true };
  const engine = new Engine({
    schema,
    store: memoryStore(),
    access,
    hash,
    now: () => ++t,
    authentic: () => true,
  });
  const db = clientOf(engine, 'ana');
  const person = await db.person.create({
    data: { entity: 'p:1', name: 'Asha' },
  });
  if (person.kind !== 'effect') throw new Error('refused');
  const made = await db.reading.create({
    data: {
      entity: 'p:1',
      value: 6,
      unit: 'mmol/L',
      person: { connect: { id: person.record.id } },
    },
  });
  expect(made.kind).toBe('effect');
  // @ts-expect-error there is no such unit
  const bad = await db.reading.create({
    data: {
      entity: 'p:1',
      value: 6,
      unit: 'stone',
      person: { connect: { id: 'x' } },
    },
  });
  expect(bad).toMatchObject({ code: 'bad-request' });
  const all = await db.reading.findMany({ include: { person: true } });
  expect(all).toMatchObject({
    value: [{ value: 6, person: { name: 'Asha' } }],
  });
});
