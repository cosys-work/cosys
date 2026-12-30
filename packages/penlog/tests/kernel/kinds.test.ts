import { readFileSync } from 'node:fs';

import { PenError, type Rec } from '@cosys/meta';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { changedKinds, describedKinds, kind, kindsOf, type Described, type Schema } from '../../src/kernel/kinds.ts';
import { changeOf, MEMBERSHIP } from '../../src/kernel/members.ts';
import { PenLog } from '../../src/kernel/open.ts';
import { memoryRemote } from '../../src/kernel/remote.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';
import { records } from '../../src/user/records.ts';

const body = z.object({ degrees: z.int(), place: z.string().default('roof') });
const samples = [
  { degrees: 20 },
  { degrees: 20, place: 'hall' },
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
    expect(() => kind('slow@1', { body: later, samples: [1] }).read(1)).toThrow('at once');
  });
});

describe('a field that the schema does not know', () => {
  const refusal = (schema: Schema, given: unknown, more = {}): string => {
    try {
      kind('x@1', { body: schema, samples: [given], ...more }).read(given);
      return 'taken';
    } catch (e) {
      return (e as Error).message;
    }
  };
  const nested = z.object({
    rows: z.array(z.object({ n: z.number() })),
    at: z.object({ place: z.string() }).optional(),
  });

  it('is refused by its path, however deep, where it would be left out', () => {
    expect(refusal(body, { degrees: 1, note: 'a' })).toBe(
      'note would be left out, since x@1 does not keep it',
    );
    const given = { rows: [{ n: 1 }, { n: 2, unit: 'C' }], at: { place: 'a', floor: 2 } };
    expect(refusal(nested, given)).toContain('rows.1.unit and at.floor would be left out');
    expect(refusal(z.tuple([z.number()]).rest(z.number()), [1, 2])).toBe('taken');
  });

  it('is left out where the kind says so', () => {
    const loose = kind('x@1', { body, samples: [1], dropsUnknown: true });
    expect(loose.read({ degrees: 1, note: 'a' })).toEqual({ degrees: 1, place: 'roof' });
  });

  it('is not seen in what a schema keeps, adds or reads whole', () => {
    expect(refusal(z.looseObject({ n: z.number() }), { n: 1, more: 2 })).toBe('taken');
    expect(refusal(body, { degrees: 1, place: undefined })).toBe('taken');
    expect(
      refusal(z.object({ at: z.object({ ms: z.number() }).transform((o) => new Date(o.ms)) }), {
        at: { ms: 1 },
      }),
    ).toBe('taken');
  });
});

describe('kinds in a plain log', () => {
  const plain = (kinds: Parameters<typeof kindsOf>[0], door: () => null = () => null) =>
    PenLog.open({ ...kindsOf(kinds), engine: memoryEngine(), door });
  const rec = (id: string, given: unknown, concept = 'reading@1'): Rec => ({
    ...{ id, concept, author: 'ana', stamp: 1, entity: 'sensor:1', refs: [] },
    body: given,
  });

  it('keep a record as its id was made, so a default is filled in before it', async () => {
    const log = await plain([reading]);
    const given = { degrees: 20 };
    await expect(log.append([rec('a', given)])).rejects.toThrow('save what it reads');
    await log.append([rec('a', reading.read(given))]);
    expect((await log.scan({}))[0]?.body).toEqual({ degrees: 20, place: 'roof' });
  });

  it('are asked of what is pulled: one refuses a tile, and one that is not known yet has it wait', async () => {
    const [open, remote] = [
      await PenLog.open({ engine: memoryEngine(), door: () => null }),
      memoryRemote(),
    ];
    await open.append([rec('bad', { degrees: 'warm', place: 'a' })]);
    await open.append([rec('good', { degrees: 1, place: 'a' })]);
    await open.append([rec('said', 'a', 'note@1')]);
    await open.push(remote);
    const engine = memoryEngine();
    const older = await PenLog.open({ ...kindsOf([reading]), engine, door: () => null });
    const first = await older.pull(remote);
    expect([first.taken, first.waiting.length]).toEqual([1, 1]);
    expect(first.refused).toEqual([
      { name: expect.any(String) as string, why: expect.stringContaining('degrees') as string },
    ]);
    const newer = await PenLog.open({ ...kindsOf([reading, note]), engine, door: () => null });
    expect(await newer.pull(remote, first.place)).toMatchObject({ taken: 1, waiting: [] });
    expect((await newer.scan({})).map((r) => r.id).sort()).toEqual(['good', 'said']);
  });

  it('come after the door, whose no is the one that is said', async () => {
    const log = await PenLog.open({
      ...kindsOf([reading]),
      engine: memoryEngine(),
      door: () => 'not on the roll',
    });
    await expect(log.append([rec('a', 'nonsense')])).rejects.toThrow('not on the roll');
  });

  it('let changes of membership in, which say all in their refs', async () => {
    const change = { ...rec('m', {}, MEMBERSHIP), refs: changeOf(null, { manages: ['ana'] }) };
    const log = await plain([reading]);
    await log.append([change]);
    await expect(log.append([{ ...change, id: 'n', body: { note: 'a' } }])).rejects.toThrow(
      'empty',
    );
    const sealed = await opened([reading]);
    const { id: _, author: __, ...draft } = change;
    expect(await sealed.append([draft])).toHaveLength(1);
  });

  it('cannot be given to a log that is held without its keys', async () => {
    await expect(
      PenLog.open({ ...kindsOf([reading]), engine: memoryEngine(), door: () => null, vault: null }),
    ).rejects.toThrow('without its keys');
  });
});

describe('what a build saved of its kinds', () => {
  it('is read alike here and in Rust', () => {
    const file = new URL('../../vectors/kinds.json', import.meta.url);
    const saved = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Described>;
    const shared = z.object({
      degrees: z.number(),
      place: z.string().default('roof'),
      rows: z.array(z.object({ n: z.int() })).optional(),
    });
    const given = saved['reading@1']?.samples.map((s) => s.given) as [unknown, ...unknown[]];
    expect(changedKinds([kind('reading@1', { body: shared, samples: given })], saved)).toEqual([]);
  });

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
    expect(changed(z.looseObject(body.shape))[0]).toMatch(/"more":1.* and it was refused/);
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

describe('a schema that throws', () => {
  it('refuses the record, and leaves no rejection behind that would end the program', async () => {
    const left: unknown[] = [];
    const note = (e: unknown): void => void left.push(e);
    process.on('unhandledRejection', note);
    try {
      const Bad = kind('bad@1', {
        body: z.object({ a: z.any().transform((v: { x: { y: number } }) => v.x.y) }),
        samples: [{ a: { x: { y: 1 } } }],
      });
      expect(() => Bad.read({ a: 1 })).toThrow('gave no answer at once');
      await new Promise((done) => setTimeout(done, 20));
      expect(left).toEqual([]);
    } finally {
      process.off('unhandledRejection', note);
    }
  });
});

describe('a record that ends another', () => {
  const made = (ends: boolean) =>
    kind('visit@1', { body: z.object({ n: z.number() }), samples: [{ n: 1 }], delete: ends });
  const end = { concept: 'visit@1', entity: 'e:1', stamp: 2, body: null, refs: [] };

  it('is let in when its kind says so, and refused otherwise', async () => {
    const open = (ends: boolean) =>
      SealedLog.open({
        engine: memoryEngine(),
        vault: memoryVault(),
        signer: signerOf(new Uint8Array(32).fill(7)),
        door: () => null,
        ...kindsOf([made(ends)]),
      });
    await expect((await open(false)).append([end])).rejects.toThrow('expected object');
    const log = await open(true);
    expect(await log.append([end])).toHaveLength(1);
    expect(() => records(log, made(true))).toThrow('@cosys/prismql');
  });

  it('is part of what is saved of a kind', () => {
    const [plain, ended] = [describedKinds([made(false)]), describedKinds([made(true)])];
    expect(plain['visit@1']).not.toHaveProperty('delete');
    expect(changedKinds([made(true)], ended)).toEqual([]);
    expect(changedKinds([made(false)], ended)[0]).toContain('no longer lets a record be ended');
    expect(changedKinds([made(true)], plain)[0]).toContain('now lets a record be ended');
  });
});
