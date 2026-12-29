import { z } from 'zod';
import { expect, it } from 'vitest';

import { registerKinds } from '../src/kinds.ts';
import { syncEntrySchema, toWireRow } from '../src/row.ts';
import { blankRowFields, registerRowFields } from '../src/row-fields.ts';

const core = {
  id: '01HF7YAT000000000000000000',
  kind: 'field_note',
  occurredAt: '2026-12-27T00:00:00Z',
  recordedAt: '2026-12-27T00:00:00Z',
  deviceId: 'phone',
  source: 'manual',
  supersedesId: null,
  targetId: null,
  payload: '{}',
};
registerKinds('field_test', { field_note: { travels: true } });

it('a row needs no field an app did not register, and loses one nobody did', () => {
  expect(syncEntrySchema.parse(core)).toEqual(core);
  expect(syncEntrySchema.parse({ ...core, glucoseMgdl: 100 })).toEqual(core);
});

it('refuses a row whose own fields do not hold, and says which', () => {
  const read = syncEntrySchema.safeParse({ ...core, id: 'x', deviceId: '' });
  expect(read.success).toBe(false);
  expect(read.error!.issues.map((issue) => issue.path.join('.'))).toEqual(['id', 'deviceId']);
  expect(syncEntrySchema.safeParse(null).success).toBe(false);
  expect(syncEntrySchema.safeParse({ ...core, kind: 'nobody_registered_this' }).success).toBe(
    false,
  );
});

it('a registered field is read, filled in when absent, and checked', () => {
  registerRowFields('field_test', { stars: { schema: z.int().max(5).nullable(), empty: null } });
  registerRowFields('field_test', { stars: { schema: z.int().max(5).nullable(), empty: null } });
  expect(blankRowFields()).toEqual({ stars: null });
  expect(syncEntrySchema.parse(core)).toEqual({ ...core, stars: null });
  expect(syncEntrySchema.parse({ ...core, stars: 4 })).toEqual({ ...core, stars: 4 });
  expect(syncEntrySchema.safeParse({ ...core, stars: 9 }).success).toBe(false);
  expect(toWireRow({ ...core, supersededKind: 'meal' })).toEqual(core);
  expect(toWireRow({ ...core, stars: 2 })).toEqual({ ...core, stars: 2 });
});

it('refuses a name that is taken, and an empty value its schema refuses', () => {
  const field = { schema: z.string(), empty: '' };
  expect(() => registerRowFields('field_test', { payload: field })).toThrow('cannot name');
  expect(() => registerRowFields('field_test', { supersededKind: field })).toThrow('cannot name');
  expect(() => registerRowFields('other', { stars: field })).toThrow("already field_test's");
  expect(() => registerRowFields('field_test', { stars: field })).toThrow('twice, differently');
  expect(() => registerRowFields('field_test', { size: { schema: z.int(), empty: null } })).toThrow(
    'refuses its own empty',
  );
});
