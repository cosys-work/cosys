import { PenError } from '@cosys/meta';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { changedKinds, describedKinds, kind, kindsOf, type Described, type Schema } from '../../src/kernel/kinds.ts';
import { memoryRemote } from '../../src/kernel/remote.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';
import { records } from '../../src/user/records.ts';

const body = z.object({ degrees: z.int(), place: z.string().default('roof') });
const samples = [
  { degrees: 20 },
  { degrees: 20, place: 'hall', more: 1 },
  { degrees: 'warm' },
] as const;
const reading = kind('reading@1', { body, samples, shape: { degrees: 'int' } });
const note = kind('note@1', { body: z.string().min(1), samples: ['a', ''] });
const signer = signerOf(new Uint8Array(32).fill(7));
const opened = (kinds: Parameters<typeof kindsOf>[0]) =>
  SealedLog.open({
    ...kindsOf(kinds),
    engine: memoryEngine(),
    vault: memoryVault(),
    signer,
    door: () => null,
  });

describe('a kind', () => {
  it('gives the door its reader, and what is read its type', async () => {
    const log = await opened([reading, note]);
    await log.append([
      reading.draft({ entity: 'sensor:1', body: { degrees: 21 }, stamp: 2 }),
      reading.draft({ entity: 'sensor:2', body: { degrees: 19, place: 'hall' }, stamp: 1 }),
      note.draft({ entity: 'sensor:1', body: 'cleaned' }),
    ]);
    const { value } = await records(log, reading).all();
    expectTypeOf(value[0]!.body).toEqualTypeOf<{ degrees: number; place: string }>();
    expect(value.map((r) => r.body)).toEqual([
      { degrees: 19, place: 'hall' },
      { degrees: 21, place: 'roof' },
    ]);
    const [one] = (await records(log, reading).all({ entity: 'sensor:1' })).value;
    expect(one?.body.degrees).toBe(21);
    const [said] = (await records(log, note).all()).value;
    expectTypeOf(said!.body).toEqualTypeOf<string>();
    expect(Date.now() - said!.stamp).toBeLessThan(5000);
    await log.redact([one!.id], { stamp: 3 });
    const after = await records(log, reading).all();
    expect([after.value.length, after.redacted]).toEqual([1, [one!.id]]);
    // @ts-expect-error a note is text
    note.draft({ entity: 'sensor:1', body: 1 });
  });

  it('is refused at the door when its schema refuses it, with what is wrong', async () => {
    const log = await opened([reading]);
    const wrong = {
      ...reading.draft({ entity: 'e', body: { degrees: 1 } }),
      body: { degrees: 'x' },
    };
    await expect(log.append([wrong])).rejects.toThrow('degrees: Invalid input');
    await expect(log.append([note.draft({ entity: 'e', body: 'a' })])).rejects.toThrow(
      'its concept is not known here',
    );
  });

  it('that is not known here yet is read once it is', async () => {
    const [ana, remote] = [await opened([reading, note]), memoryRemote()];
    const ids = await ana.append([note.draft({ entity: 'e', body: 'a' })]);
    await ana.push(remote);
    const older = await opened([reading]);
    await older.pull(remote);
    await older.accept(await ana.keys(ids));
    expect((await records(older, note).all()).value).toEqual([]);
    expect((await older.scan({ ids }))[0]?.body).toEqual({
      '@invalid': 'its concept is not known here',
    });
  });

  it('has a version, a schema that answers at once, and a name of its own', () => {
    for (const name of ['reading', 'reading@', 'reading@0', 'reading@01', 'a b@1', '@1'])
      expect(() => kind(name, { body, samples })).toThrow(PenError);
    expect(() => kindsOf([reading, reading])).toThrow('same name');
    const later: Schema = {
      '~standard': { version: 1, vendor: 'x', validate: async (value) => ({ value }) },
    };
    expect(() => kind('slow@1', { body: later, samples: [1] }).read(1)).toThrow('cannot');
  });
});

describe('what a build saved of its kinds', () => {
  const saved = JSON.parse(JSON.stringify(describedKinds([reading, note]))) as Record<
    string,
    Described
  >;
  const changed = (schema: Schema, given: readonly [unknown, ...unknown[]] = samples) =>
    changedKinds([kind('reading@1', { body: schema, samples: given }), note], saved);

  it('finds nothing where nothing changed, whatever samples were added', () => {
    expect(changedKinds([reading, note], saved)).toEqual([]);
    expect(changed(body, [{ degrees: 1 }])).toEqual([]);
  });

  it('finds what a kind takes now and did not, and the other way round', () => {
    expect(changed(z.object({ degrees: z.number(), place: z.string().default('roof') }))).toEqual([
      'reading@1 has another schema than was saved: leave it, and begin reading@2',
    ]);
    expect(changed(z.looseObject(body.shape))[0]).toContain('reads {"degrees":20,"more":1');
    // Its description is the same, so only the samples tell.
    expect(changed(body.refine((b) => b.place !== 'hall'))).toEqual([
      expect.stringMatching(/as refused, and it was .*begin reading@2$/),
    ]);
  });

  it('finds a kind that is gone, and one that nobody saved', () => {
    expect(changedKinds([note], saved)).toEqual([expect.stringContaining('reading@1 is gone')]);
    const next = kind('reading@2', { body, samples });
    expect(changedKinds([reading, note, next], saved)).toEqual([
      expect.stringContaining('reading@2 is new'),
    ]);
    expect(changedKinds([reading], { ...saved, 'x@9': saved['note@1'] as Described })).toEqual([
      expect.stringContaining('note@1 is gone'),
      expect.stringContaining('x@9 is gone'),
    ]);
  });
});
