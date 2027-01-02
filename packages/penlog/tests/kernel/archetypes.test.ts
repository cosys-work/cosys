import { readFileSync } from 'node:fs';

import { product, versioned, type Archetype } from '@cosys/meta';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';

import { kind, kindsOf, memoryEngine, memoryVault, PenLog, records, signerOf } from '../../src/index.ts';
import { mergedBy, misfit } from '../../src/kernel/archetypes.ts';
import { changedKinds, describedKinds, type Kind } from '../../src/kernel/kinds.ts';

interface Case {
  readonly archetype: Archetype;
  readonly bodies: readonly unknown[];
  readonly value?: unknown;
  readonly no?: readonly { readonly at: number; readonly why: string }[];
  readonly fails?: string;
}
const cases = JSON.parse(
  readFileSync(new URL('../../vectors/archetypes.json', import.meta.url), 'utf8'),
) as Case[];
const asJson = (x: unknown): unknown => JSON.parse(JSON.stringify(x));

describe('what records come to, by their archetype', () => {
  it('is as the shared vectors say', () => {
    for (const { archetype, bodies, value, no = [], fails } of cases) {
      const found = bodies.flatMap((x, at) => {
        const why = misfit(archetype, x);
        return why === null ? [] : [{ at, why }];
      });
      expect(found).toEqual(no);
      if (fails !== undefined) expect(() => mergedBy(archetype, bodies)).toThrow(fails);
      else if (no.length === 0) expect(asJson(mergedBy(archetype, bodies))).toEqual(value);
    }
  });

  it('is the same in any order, and however often a record comes, for the four that only join', () => {
    const joins = ['least', 'any', 'every', 'ranked'];
    const fit = cases.filter((c) => joins.includes(c.archetype._tag) && c.value !== undefined);
    expect(new Set(fit.map((c) => c.archetype._tag)).size).toBe(4);
    for (const { archetype, bodies, value } of fit)
      expect(asJson(mergedBy(archetype, [...bodies].reverse().concat(bodies)))).toEqual(value);
  });

  it('is never less than zero by its sign alone', () => {
    expect(mergedBy({ _tag: 'algebraic' }, [-0])).toBe(0);
    expect(mergedBy({ _tag: 'monoidal' }, [-0])).toBe(0);
  });
});

const Visit = kind('visit@1', {
  body: z.object({ count: z.int(), tags: z.array(z.string()), by: z.string().optional() }),
  samples: [{ count: 1, tags: ['quiet'] }],
  archetype: product({ count: 'monoidal', tags: 'algebraic', by: 'ephemeral' }),
});
const Place = kind('place@1', {
  body: z.object({ city: z.string() }),
  samples: [{ city: 'Patan' }],
  archetype: versioned('categorical'),
});
const Degrees = kind('degrees@1', {
  body: z.object({ celsius: z.number() }),
  samples: [{ celsius: 20 }],
  archetype: 'numerical',
});
const Note = kind('note@1', { body: z.object({ text: z.string() }), samples: [{ text: 'a' }] });

const open = () =>
  PenLog.open({
    engine: memoryEngine(),
    vault: memoryVault(),
    signer: signerOf(new Uint8Array(32).fill(1)),
    door: () => null,
    ...kindsOf([Visit, Place, Degrees, Note]),
  });

describe('the value of an entity', () => {
  it('adds up, joins and keeps each part its own way, without what was redacted', async () => {
    const log = await open();
    const visits = records(log, Visit);
    expect((await visits.value('park:1')).value).toBeNull();
    const [first = ''] = await visits.addAll([
      { entity: 'park:1', stamp: 1, body: { count: 2, tags: ['quiet'], by: 'ana' } },
      { entity: 'park:1', stamp: 3, body: { count: 3, tags: ['old', 'quiet'] } },
      { entity: 'park:2', stamp: 2, body: { count: 9, tags: [] } },
    ]);
    const { value, point, others, redacted } = await visits.value('park:1');
    expectTypeOf(value).toEqualTypeOf<{
      readonly count?: number;
      readonly tags?: string[];
      readonly by?: string;
    } | null>();
    expect(value).toEqual({ count: 5, tags: ['quiet', 'old'], by: 'ana' });
    expect([point, others, redacted]).toEqual([await log.point(), [], []]);

    await log.redact([first], { stamp: 4 });
    const after = await visits.value('park:1');
    expect(after.value).toEqual({ count: 3, tags: ['old', 'quiet'] });
    expect(after.redacted).toEqual([first]);
  });

  it('is the latest version of a kind that has them, with those written apart beside it', async () => {
    const log = await open();
    const places = records(log, Place);
    await places.add({ entity: 'shop:1', stamp: 1, body: { city: 'Patan' } });
    await places.replace({ entity: 'shop:1', stamp: 2, body: { city: 'Thimi' } });
    await places.add({ entity: 'shop:1', stamp: 3, body: { city: 'Kirtipur' } });
    const { value, others } = await places.value('shop:1');
    expectTypeOf(value).toEqualTypeOf<{ city: string } | null>();
    expect([value, others.map((r) => r.body.city)]).toEqual([{ city: 'Kirtipur' }, ['Thimi']]);
  });

  it('is every measurement, in order', async () => {
    const degrees = records(await open(), Degrees);
    await degrees.add({ entity: 'roof', stamp: 2, body: { celsius: 21 } });
    await degrees.add({ entity: 'roof', stamp: 1, body: { celsius: 20 } });
    const { value } = await degrees.value('roof');
    expectTypeOf(value).toEqualTypeOf<readonly { celsius: number }[] | null>();
    expect(value).toEqual([{ celsius: 20 }, { celsius: 21 }]);
  });

  it('is refused for a kind that names no archetype, which can still be replaced', async () => {
    const notes = records(await open(), Note);
    await expect(notes.value('n')).rejects.toThrow('note@1 does not say how its records merge');
    await notes.replace({ entity: 'n', stamp: 1, body: { text: 'a' } });
  });
});

describe('a kind with an archetype', () => {
  it('has versions to replace only when it is versioned', async () => {
    const visits = records(await open(), Visit);
    const body = { count: 1, tags: [] };
    await expect(visits.replace({ entity: 'x', stamp: 1, body })).rejects.toThrow(
      'visit@1 has no versions',
    );
  });

  it('refuses a body that cannot be merged so, at the door as well', async () => {
    const Sum = kind('sum@1', {
      body: z.object({ n: z.union([z.number(), z.string()]).nullable() }),
      samples: [{ n: 1 }],
      archetype: 'monoidal',
    });
    expect(() => Sum.read({ n: 'two' })).toThrow('n is added up, and it is not a number');
    expect(Sum.read({ n: null })).toEqual({ n: null });
    const log = await PenLog.open({
      engine: memoryEngine(),
      vault: memoryVault(),
      signer: signerOf(new Uint8Array(32).fill(1)),
      door: () => null,
      ...kindsOf([Sum]),
    });
    await expect(
      records(log, Sum).add({ entity: 'x', stamp: 1, body: { n: 'two' } }),
    ).rejects.toThrow('not a number');
  });

  it('is refused when its archetype is none', () => {
    const body = z.object({});
    expect(() => kind('x@1', { body, samples: [{}], archetype: 'summed' as never })).toThrow(
      'x@1: archetype summed is not one of',
    );
  });

  it('is saved with it, and a change of it is told', () => {
    const saved = asJson(describedKinds([Visit, Note])) as ReturnType<typeof describedKinds>;
    expect(changedKinds([Visit, Note], saved)).toEqual([]);
    const note = { ...Note, archetype: { _tag: 'ephemeral' } } as Kind;
    expect(changedKinds([{ ...Visit, archetype: undefined } as Kind, note], saved)).toEqual([
      expect.stringContaining('visit@1 no longer merges as it did'),
      expect.stringContaining('note@1 now says how its records merge'),
    ]);
  });
});
