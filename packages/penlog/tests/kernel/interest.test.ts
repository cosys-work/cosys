import { generateSigningKey } from '@cosys/crypto';
import { gen, mulberry32, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { memoryEngine, type Engine } from '../../src/kernel/engine.ts';
import { covers, interestOf, interestOrder, joined, type Interest, type Takes } from '../../src/kernel/interest.ts';
import { copyStore, Log, MADE_FROM, type Place } from '../../src/kernel/log.ts';
import { memoryRemote, type TileSource } from '../../src/kernel/remote.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';
import { anything } from '../../src/testing.ts';

const door = (): null => null;
const CONCEPTS = ['a@1', 'b@1', 'c@1'];
const recordOf = (i: number): Rec => ({
  id: `r${i}`,
  concept: CONCEPTS[i % 3] as string,
  author: 'ana',
  stamp: i,
  entity: i % 4 ? `p/${i % 4}` : '', // none, as in what is sealed
  refs: i >= 5 ? [{ role: 'after', target: `r${i - 5}` }] : [],
  body: { n: i },
});
const logOf = (interest?: Interest, engine: Engine = memoryEngine()): Log =>
  new Log({ engine, door, ...(interest && { interest }) });
const idsIn = async (log: Log): Promise<string[]> => (await log.scan({})).map((r) => r.id).sort();
const takes = (x: Takes, r: Rec): boolean =>
  !x ||
  !!x.concepts?.includes(r.concept) ||
  !!x.entities?.includes(r.entity) ||
  r.refs.some((ref) => !!x.targets?.includes(ref.target));
/** A source that counts what is read from it, and forgets the order it was filled in when told to. */
const counted = (
  source: TileSource,
  tail: boolean,
): { source: TileSource; reads: () => number } => {
  let n = 0;
  const { since } = source;
  return {
    reads: () => n,
    source: {
      nameOf: source.nameOf,
      list: source.list,
      get: async (name) => {
        n++;
        return source.get(name);
      },
      ...(tail && since && { since }),
    },
  };
};
const some = (r: () => number): Takes =>
  gen.int(0, 5)(r) === 0
    ? null
    : interestOf({
        concepts: CONCEPTS.filter(() => gen.int(0, 2)(r) === 0),
        entities: ['', 'p/1', 'p/2'].filter(() => gen.int(0, 3)(r) === 0),
        targets: ['r0', 'r1', 'r2'].filter(() => gen.int(0, 3)(r) === 0),
      });

describe('interests', () => {
  it('are ordered by containment, and one that contains another takes all it takes', () => {
    const r = mulberry32(7);
    const records = Array.from({ length: 40 }, (_, i) => recordOf(i));
    for (let i = 0; i < 500; i++) {
      const [a, b] = [some(r), some(r)];
      const both = joined(a, b);
      expect(covers(both, a) && covers(both, b)).toBe(true);
      for (const x of records) {
        expect(takes(both, x)).toBe(takes(a, x) || takes(b, x));
        if (covers(a, b) && takes(b, x)) expect(takes(a, x)).toBe(true);
      }
      const back = { same: 'same', contains: 'within', within: 'contains', apart: 'apart' };
      expect(interestOrder(b, a)).toBe(back[interestOrder(a, b)]);
    }
    expect(interestOrder({ concepts: ['a@1'] }, { entities: ['a@1'] })).toBe('apart');
    expect(interestOrder(null, {})).toBe('contains');
  });
});

describe('a log with an interest', () => {
  it('takes all that it asked for, from a log and from mailboxes, whichever way it is changed', async () => {
    for (let seed = 1; seed <= 60; seed++) {
      const r = mulberry32(seed);
      const from = logOf();
      const box = memoryRemote();
      const sources = [from.served(), box, { ...counted(box, false).source }];
      const engines = sources.map(() => memoryEngine());
      const places: (Place | undefined)[] = sources.map(() => undefined);
      const wants: Takes[] = sources.map(() => null);
      let made = 0;
      for (let step = 0; step < 6; step++) {
        const more = Array.from({ length: gen.int(1, 7)(r) }, () => recordOf(made++));
        await from.append(more);
        if (gen.int(0, 3)(r) === 0) await from.cut(gen.pick(CONCEPTS)(r));
        await from.push(box);
        for (const [i, source] of sources.entries()) {
          const interest = some(r);
          wants[i] = interest;
          const log = logOf(interest ?? undefined, engines[i]);
          const pulled = await log.pull(source, places[i]);
          places[i] = JSON.parse(JSON.stringify(pulled.place)) as Place;
          const held = new Set(await idsIn(log));
          for (let n = 0; n < made; n++)
            if (takes(interest, recordOf(n)))
              expect([seed, step, i, n, held.has(`r${n}`)]).toEqual([seed, step, i, n, true]);
        }
      }
    }
  }, 60_000);

  it('leaves the rest, and reads a tile it did not want only once', async () => {
    const from = logOf();
    await from.append(Array.from({ length: 30 }, (_, i) => recordOf(i)));
    const box = memoryRemote();
    await from.push(box);
    const engine = memoryEngine();
    const log = logOf({ concepts: ['a@1'] }, engine);
    // As S3 is: no tail, so every pull lists it whole.
    const listed = counted(box, false);
    expect((await log.pull(listed.source)).taken).toBe(10);
    expect(listed.reads()).toBe(3);
    expect((await log.scan({})).every((r) => r.concept === 'a@1')).toBe(true);
    await log.pull(listed.source);
    expect(listed.reads()).toBe(3);
    // What was passed over is still noted after the store moves to another engine.
    const other = memoryEngine();
    await copyStore(engine, other);
    await logOf({ concepts: ['a@1'] }, other).pull(listed.source);
    expect(listed.reads()).toBe(3);

    // Another log can tell what is in its tiles, so it names only what is wanted.
    const served = counted(from.served(), true);
    await logOf({ concepts: ['a@1'] }).pull(served.source);
    expect(served.reads()).toBe(1);
  });

  it('keeps its place for a narrower interest, and lists once for a wider one', async () => {
    const from = logOf();
    await from.append(Array.from({ length: 30 }, (_, i) => recordOf(i)));
    const asked: (string | null)[] = [];
    const real = from.served();
    const source: TileSource = {
      ...real,
      since: (after, interest) => {
        asked.push(after);
        return real.since(after, interest);
      },
    };
    const engine = memoryEngine();
    const two = { concepts: ['a@1', 'b@1'] };
    const { place } = await logOf(two, engine).pull(source);
    const narrow = await logOf({ concepts: ['b@1'] }, engine).pull(source, place);
    const back = await logOf(two, engine).pull(source, narrow.place);
    const wide = await logOf(undefined, engine).pull(source, back.place);
    expect(asked).toEqual([null, place.of, null, null]);
    expect([narrow.taken, back.taken, wide.taken]).toEqual([0, 0, 10]);
  });

  it('says what the source could not answer for', async () => {
    const narrow = logOf({ concepts: ['a@1'], targets: ['r1'] });
    const ask = async (interest?: Interest): Promise<unknown> =>
      (await logOf(interest).pull(narrow.served())).lacks;
    expect(await ask({ concepts: ['a@1'] })).toBeNull();
    expect(await ask({ concepts: ['a@1', 'b@1'], entities: ['p/1'] })).toEqual({
      concepts: ['b@1'],
      entities: ['p/1'],
    });
    expect(await ask()).toBe('the rest');
    // A mailbox does not know what those who fill it take.
    expect(await logOf({ concepts: ['a@1'] }).pull(memoryRemote())).not.toHaveProperty('lacks');
  });
});

describe('a sealed log with an interest', () => {
  const NOTE = 'note@1';
  const open = async (interest?: Interest) =>
    SealedLog.open({
      content: anything,
      engine: memoryEngine(),
      vault: memoryVault(),
      signer: signerOf(generateSigningKey()),
      door,
      ...(interest && { interest }),
    });
  const draft = (concept: string, target?: string) => ({
    concept,
    stamp: 1,
    entity: 'sita',
    refs: target ? [{ role: MADE_FROM, target }] : [],
    body: { n: 1 },
  });

  it('is always sent an erasure, and cannot ask by entity', async () => {
    const ana = await open();
    const [note = ''] = await ana.append([draft(NOTE)]);
    await ana.append([draft('other@1')]);
    const bina = await open({ concepts: [NOTE] });
    const { place } = await bina.pull(ana.served());
    await bina.accept(await ana.keys([note]));
    expect((await bina.scan({ concepts: [NOTE, 'other@1'] })).map((r) => r.id)).toEqual([note]);
    await ana.redact([note], { stamp: 2 });
    const second = await bina.pull(ana.served(), place);
    expect(second.lacks).toBeNull();
    expect((await bina.lostOf(NOTE)).redacted).toHaveLength(1);
    await expect(open({ entities: ['sita'] })).rejects.toThrow(/hides its entity/);
  });

  it('asks for what points at a record', async () => {
    const ana = await open();
    const [note = ''] = await ana.append([draft(NOTE)]);
    const [made = ''] = await ana.append([draft('other@1', note)]);
    await ana.append([draft('third@1', made)]);
    const bina = await open({ targets: [note] });
    await bina.pull(ana.served());
    await bina.accept(await ana.keys([note, made]));
    expect((await bina.partsOf([note, made])).flatMap((p) => p.rows)).toHaveLength(1);
    expect(await bina.parts(['third@1'])).toEqual([]);
  });
});
