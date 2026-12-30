import type { Rec } from '@cosys/meta';
import { toStandardJsonSchema } from '@valibot/to-json-schema';
import { type } from 'arktype';
import { Schema as Effect } from 'effect';
import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { changedKinds, describedKinds, kind, kindsOf, type Schema } from '../../src/kernel/kinds.ts';
import { memoryEngine, memoryVault, PenLog, signerOf } from '../../src/index.ts';

const effect = Effect.Struct({ degrees: Effect.Finite });
const strictArk = type({ '+': 'reject', degrees: 'number' });

/** One shape in each library, and the same with another field, as a later build could have it. */
const LIBRARIES: Readonly<Record<string, readonly [Schema, Schema]>> = {
  zod: [z.object({ degrees: z.number() }), z.object({ degrees: z.number(), more: z.string() })],
  valibot: [
    toStandardJsonSchema(v.object({ degrees: v.number() })),
    toStandardJsonSchema(v.object({ degrees: v.number(), more: v.string() })),
  ],
  arktype: [strictArk, type({ degrees: 'number', more: 'string' })],
  effect: [
    Effect.toStandardJSONSchemaV1(Effect.toStandardSchemaV1(effect)),
    Effect.toStandardJSONSchemaV1(
      Effect.toStandardSchemaV1(Effect.Struct({ degrees: Effect.Finite, more: Effect.String })),
    ),
  ],
};
const samples = [{ degrees: 20 }, { degrees: 'warm' }] as const;
const signer = signerOf(new Uint8Array(32).fill(7));
const rec = (id: string, body: unknown): Rec => ({
  id,
  concept: 'reading@1',
  author: 'ana',
  stamp: 1,
  entity: 'sensor:1',
  refs: [],
  body,
});

describe.each(Object.entries(LIBRARIES))('a kind with a schema of %s', (_, [body, grown]) => {
  const Reading = kind('reading@1', { body, samples });
  const opens = { ...kindsOf([Reading]), door: () => null };
  const wrong: readonly (readonly [unknown, RegExp])[] = [
    [{ degrees: 'warm' }, /refused: degrees\b/],
    [{}, /refused: degrees\b/],
    [{ degrees: 20, more: 1 }, /more\b/],
  ];

  it('is checked in a sealed log', async () => {
    const log = await PenLog.open({
      ...opens,
      engine: memoryEngine(),
      vault: memoryVault(),
      signer,
    });
    const draft = (given: unknown) => ({
      ...{ concept: 'reading@1', entity: 'sensor:1', stamp: 1, refs: [] },
      body: given,
    });
    for (const [given, why] of wrong) await expect(log.append([draft(given)])).rejects.toThrow(why);
    await log.append([draft({ degrees: 20 })]);
    expect((await log.scan({})).map((r) => r.body)).toEqual([{ degrees: 20 }]);
  });

  it('is checked in a plain log', async () => {
    const log = await PenLog.open({ ...opens, engine: memoryEngine() });
    for (const [given, why] of wrong)
      await expect(log.append([rec('a', given)])).rejects.toThrow(why);
    await log.append([rec('a', { degrees: 20 })]);
    expect((await log.scan({})).map((r) => r.body)).toEqual([{ degrees: 20 }]);
  });

  it('is held to what was saved of it', () => {
    const saved = JSON.parse(JSON.stringify(describedKinds([Reading]))) as ReturnType<
      typeof describedKinds
    >;
    expect(changedKinds([Reading], saved)).toEqual([]);
    const now = changedKinds([kind('reading@1', { body: grown, samples })], saved);
    expect(now).toContain(
      'reading@1 has another schema than was saved: leave it, and begin reading@2',
    );
  });
});

describe('a schema that does not describe itself', () => {
  const saving = (body: Schema) => () => describedKinds([kind('reading@1', { body, samples })]);

  it('is not saved, and the reason says what to do', () => {
    expect(saving(v.object({ degrees: v.number() }))).toThrow('toStandardJsonSchema');
    expect(saving(Effect.toStandardSchemaV1(effect))).toThrow('toStandardJSONSchemaV1');
    expect(saving(z.object({ at: z.date() }))).toThrow(/Date .*`describes`/);
  });

  it('fails the check of a kind that was saved, and of one that is new', () => {
    const plain = kind('reading@1', { body: v.object({ degrees: v.number() }), samples });
    const saved = { 'reading@1': { schema: { vendor: 'valibot' }, samples: [] } };
    for (const was of [saved, {}])
      expect(changedKinds([plain], was)).toEqual([expect.stringContaining('could go unseen')]);
  });

  it('is saved with the description that its kind gives', () => {
    const described = (describes: Record<string, unknown>) =>
      kind('reading@1', { body: v.object({ degrees: v.number() }), samples, describes });
    const saved = describedKinds([described({ type: 'object' })]);
    expect(saved['reading@1']?.schema).toEqual({ type: 'object' });
    expect(changedKinds([described({ type: 'object' })], saved)).toEqual([]);
    expect(changedKinds([described({ type: 'array' })], saved)).toHaveLength(1);
  });
});
