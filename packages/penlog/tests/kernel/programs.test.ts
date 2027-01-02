import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { withDiffs } from '../../src/user/diff-records.ts';
import { newestOf } from '../../src/user/newest.ts';
import { diffOf } from '../../src/kernel/diff.ts';
import { memoryEngine, type Engine } from '../../src/kernel/engine.ts';
import { kind, kindsOf } from '../../src/kernel/kinds.ts';
import { SUPERSEDES } from '../../src/kernel/log.ts';
import { SealedLog, type SealedLogOptions } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault, type Vault } from '../../src/kernel/vault.ts';

type Store = { readonly engine: Engine; readonly vault: Vault };
const Note = withDiffs(
  kind('note@1', {
    body: z.object({ n: z.array(z.number()) }),
    samples: [{ n: [1] }, {}],
  }),
);
const signer = (n: number) => signerOf(new Uint8Array(32).fill(n));
const [ana, bo] = [signer(1), signer(2)];
const store = (): Store => ({ engine: memoryEngine(), vault: memoryVault() });
/** A program that has this log open. Two of them are given the same store. */
const open = (of: Store, as = ana, more: Partial<SealedLogOptions> = {}) =>
  SealedLog.open({ ...kindsOf([Note]), ...of, signer: as, door: () => null, ...more });
const draft = (entity: string, n: readonly number[], stamp = 1) => ({
  ...{ concept: 'note@1', entity, stamp, refs: [] },
  body: { n: [...n] },
});
const one = async (log: SealedLog, d: Parameters<SealedLog['append']>[0][number]) =>
  (await log.append([d]))[0] as string;
const numbersOf = async (log: SealedLog, ids: readonly string[]) =>
  new Map((await log.scan({ ids })).map((r) => [r.id, (r.body as { n?: unknown }).n]));

/** A record of Bo's, held in this store without its key, and the key. */
async function without(of: Store): Promise<{ id: string; keys: Map<string, Uint8Array> }> {
  const there = await open(store(), bo);
  const id = await one(there, draft('a', [7]));
  const here = await open(of);
  await here.pull(there.served());
  return { id, keys: await there.keys([id]) };
}

describe('two programs with one log open', () => {
  it('read nothing that the other one closed, and everything it got a key for', async () => {
    const of = store();
    const [here, there] = [await open(of), await open(of)];
    const a = await one(here, draft('a', [1]));
    const b = await one(here, draft('b', [2]));
    const newest = newestOf(there);
    expect(await numbersOf(there, [a, b])).toEqual(
      new Map([
        [a, [1]],
        [b, [2]],
      ]),
    );
    expect((await newest.of('note@1', 'a')).value).toHaveLength(1);
    const { store: follows } = there;
    const [mark, era] = [await follows.mark?.(), there.era];
    const point = await there.point();
    let [told, lost] = [0, 0];
    there.onChange(() => told++);
    there.onLost(() => lost++);

    await here.redact([a], { stamp: 5 });
    expect(there.era).toBe(era);
    expect((await numbersOf(there, [a])).get(a)).toBeUndefined();
    expect([told > 0, lost > 0, there.era > era]).toEqual([true, true, true]);
    expect((await newest.of('note@1', 'a')).value).toEqual([]);
    expect(await follows.addedSince?.(mark as string)).toBeNull();
    // A read of the past too, and each of the other ways to ask.
    await here.move([b], { stamp: 6, to: bo.author });
    expect((await (await there.asOf(point)).scan({ ids: [b] }))[0]?.entity).toBe('');
    expect(await there.lostOf('note@1')).toEqual({ redacted: [a], moved: [b] });
    expect((await there.keys([a, b])).size).toBe(0);
    expect((await there.erasure([a])).erased).toEqual([a]);

    const late = await without(of);
    expect(await numbersOf(there, [late.id])).toEqual(new Map([[late.id, undefined]]));
    expect((await here.accept(late.keys)).taken).toBe(1);
    expect(await numbersOf(there, [late.id])).toEqual(new Map([[late.id, [7]]]));
    expect(await there.explain(late.id)).toMatchObject({ state: 'open' });
  });

  it.each(['mark', 'keys', 'handover', 'erasure', 'lostOf', 'touchedSince', 'unread'] as const)(
    'are told by `%s` as well, with no other read before it',
    async (ask) => {
      const of = store();
      const [here, there] = [await open(of), await open(of)];
      const a = await one(here, draft('a', [1]));
      await there.scan({ ids: [a] });
      const { era } = there;
      await here.redact([a], { stamp: 5 });
      if (ask === 'mark') await there.store.mark?.();
      else if (ask === 'lostOf') await there.lostOf('note@1');
      else if (ask === 'touchedSince') await there.touchedSince(1);
      else if (ask === 'unread') await there.unread(new Set()).next();
      else await there[ask]([a]);
      expect(there.era).toBeGreaterThan(era);
    },
  );

  it('see what a version reads as once the other one has the key of that', async () => {
    const of = store();
    const [far, here, there] = [await open(store(), bo), await open(of), await open(of)];
    const long = Array.from({ length: 40 }, (_, i) => i);
    const a = await one(far, draft('a', long));
    const b = await one(far, {
      ...draft('a', [], 2),
      body: diffOf({ n: long }, { n: [-1, ...long.slice(1)] }) as never,
      refs: [{ role: SUPERSEDES, target: a }],
    });
    const { kept } = await far.redact([a], { stamp: 3 });
    await here.pull(far.served());
    await here.accept(await far.keys([b]));
    expect((await numbersOf(there, [b])).get(b)).toBeUndefined();
    await here.accept(await far.keys(kept));
    expect((await numbersOf(there, [b])).get(b)).toEqual([-1, ...long.slice(1)]);
  });

  it('hear of a key that came just before the other one was stopped', async () => {
    const of = store();
    const { id, keys } = await without(of);
    const there = await open(of);
    let between = '';
    const put = async (given: ReadonlyMap<string, Uint8Array>): Promise<void> => {
      // The other one says that a key is coming, and this one looks before it is there.
      expect((await numbersOf(there, [id])).get(id)).toBeUndefined();
      between = (await there.store.mark?.()) as string;
      await of.vault.put(given);
      // And here the power goes.
      throw new Error('stopped');
    };
    const here = await open({ ...of, vault: { ...of.vault, put } });
    await expect(here.accept(keys)).rejects.toThrow('stopped');
    expect(await there.store.addedSince?.(between)).toEqual([]);
    await open(of);
    expect(await there.store.addedSince?.(between)).toBeNull();
    expect((await numbersOf(there, [id])).get(id)).toEqual([7]);
    // It is said at the next start too, in case the other one was only slow, and not after that.
    const reached = async (): Promise<number> => there.numberAt(await there.point());
    const said = await reached();
    await open(of);
    expect(await reached()).toBeGreaterThan(said);
    const last = await reached();
    await open(of);
    expect(await reached()).toBe(last);
  });

  it.each(['before', 'during'] as const)(
    'close a copy that the other one made %s an erasure',
    async (when) => {
      const [of, copies, names] = [store(), memoryEngine(), new Set<string>()];
      let meanwhile: (() => Promise<unknown>) | undefined;
      const vault: Vault = {
        ...of.vault,
        put: async (keys) => {
          const copy = [...keys.keys()].filter((name) => name.startsWith('copy '));
          for (const name of copy) names.add(name);
          const act = copy.length > 0 ? meanwhile : undefined;
          if (act) meanwhile = undefined;
          await act?.();
          await of.vault.put(keys);
        },
      };
      const here = await open(of, ana, { copies });
      const many = Array.from({ length: 300 }, (_, i) => draft('a', [i]));
      const [first] = await here.append(many);
      while (await here.warm());
      const there = await open({ ...of, vault }, ana, { copies });
      const [a] = await here.append(many.map((d) => ({ ...d, entity: 'b' })));
      const erase = () => here.redact([a as string], { stamp: 5 });
      if (when === 'during') meanwhile = erase;
      await there.scan({ entities: ['b'] });
      expect(names.size).toBe(1);
      // The other program is not asked again, as when it has ended.
      if (when === 'before') {
        expect((await of.vault.get([...names])).size).toBe(1);
        await erase();
      }
      expect((await here.erasure([a as string])).erased).toEqual([a]);
      expect((await of.vault.get([...names])).size).toBe(0);
      expect((await numbersOf(there, [first as string])).get(first as string)).toEqual([0]);
    },
  );

  it('write no more than one look costs when nobody else wrote', async () => {
    const of = store();
    let reads = 0;
    const counted: Engine = { ...of.engine, read: (keys) => (reads++, of.engine.read(keys)) };
    const here = await open({ ...of, engine: counted });
    const ids = [await one(here, draft('a', [1])), await one(here, draft('b', [2]))];
    await here.scan({ ids });
    reads = 0;
    await here.keys(ids);
    const asked = reads;
    // The same with a log that does not look.
    Object.assign(here, { look: async () => undefined });
    reads = 0;
    await here.keys(ids);
    expect(asked - reads).toBe(1);
  });
});

/**
 * Two programs whose every read and write of the store waits until the schedule lets it go, in an order that the seed gives. One can
 * be stopped: then nothing of its comes through any more.
 */
function scheduled(of: Store, seed: number) {
  let state = seed;
  const random = (n: number): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), state | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) % n;
  };
  const waiting: { readonly who: number; readonly go: () => void }[] = [];
  const stopped = new Set<number>();
  let [turn, left] = [0, 0];
  const gated = <T extends object>(who: number, what: T): T =>
    Object.fromEntries(
      Object.entries(what).map(([name, work]) => [
        name,
        (...args: unknown[]) =>
          new Promise((done, fail) => {
            const go = (): void =>
              void (work as (...x: unknown[]) => Promise<unknown>)(...args).then(done, fail);
            waiting.push({ who, go });
          }),
      ]),
    ) as T;
  return {
    random,
    program: (who: number): Store => ({
      engine: gated(who, of.engine),
      vault: gated(who, of.vault),
    }),
    /** Lets one go at a time until `until` is settled, or none is left. The first program is stopped once it did so many. */
    async run(until: Promise<unknown>, most = Infinity): Promise<void> {
      let over = false;
      const end = until.finally(() => (over = true)).catch(() => undefined);
      for (let did = 0; !over;) {
        await new Promise((next) => setImmediate(next));
        if (did === most) stopped.add(0);
        // One goes on for a while, as a program does that the system lets run.
        if (left-- === 0) [turn, left] = [random(2), random(16)];
        const ready = waiting.filter(({ who }) => !stopped.has(who));
        const own = ready.filter(({ who }) => who === turn);
        const from = own.length > 0 ? own : ready;
        const next = from[random(Math.max(1, from.length))];
        if (!next) break;
        if (next.who === 0) did++;
        waiting.splice(waiting.indexOf(next), 1);
        next.go();
      }
      if (!over && stopped.size === 0) await end;
    },
  };
}

/** More with `PENLOG_SEEDS`. */
const SEEDS = Number(process.env['PENLOG_SEEDS'] ?? 60);

describe('a redaction by one program while the other puts its key away', () => {
  const held = async (of: Store, id: string): Promise<number> => {
    const moves = (await (await open(of)).scan({ targets: [id] })).map((r) => r.id);
    return (await of.vault.get([id, ...moves, ...moves.map((m) => `to ${m}`)])).size;
  };

  it.each(Array.from({ length: SEEDS }, (_, seed) => seed))(
    'leaves no key, in any order and wherever the other one is stopped (%i)',
    async (seed) => {
      const of = store();
      const { id, keys } = await without(of);
      // Bo's record: her program redacts it, and Ana's takes its key.
      const both = scheduled(of, seed);
      const opening = Promise.all([open(both.program(0)), open(both.program(1), bo)]);
      await both.run(opening);
      const [takes, redacts] = await opening;
      const taken = takes.accept(keys).catch(() => undefined);
      const gone = redacts.redact([id], { stamp: 9 }).then(() => redacts.settle());
      const most = seed % 3 === 0 ? Infinity : both.random(24);
      await both.run(Promise.all([taken, gone]), most);
      await gone;
      // Whoever was stopped is started again. It goes on from what the other one noted.
      if (most < Infinity) await open(of);
      expect(await held(of, id)).toBe(0);
      const late = redacts.scan({ ids: [id] });
      await both.run(late);
      expect((await late)[0]?.entity).toBe('');
    },
  );

  it.each(Array.from({ length: SEEDS }, (_, seed) => seed))(
    'nor when the other one keeps the key for a new owner (%i)',
    async (seed) => {
      const of = store();
      const id = await one(await open(of), draft('a', [1]));
      const both = scheduled(of, seed);
      const opening = Promise.all([open(both.program(0)), open(both.program(1))]);
      await both.run(opening);
      const [moves, redacts] = await opening;
      const moved = moves.move([id], { stamp: 8, to: bo.author }).catch(() => undefined);
      const gone = redacts
        .redact([id], { stamp: 9 })
        .then(() => true)
        // The move may have come first, and then it is no longer Ana's.
        .catch(() => false)
        .then(async (did) => (await redacts.settle(), did));
      const most = seed % 3 === 0 ? Infinity : both.random(40);
      await both.run(Promise.all([moved, gone]), most);
      const did = await gone;
      if (most < Infinity) await open(of);
      if (did) expect(await held(of, id)).toBe(0);
    },
  );

  it.each(Array.from({ length: SEEDS }, (_, seed) => seed))(
    'and a key that came is heard of by whoever follows the log (%i)',
    async (seed) => {
      const of = store();
      const { id, keys } = await without(of);
      const both = scheduled(of, seed);
      const opening = Promise.all([open(both.program(0)), open(both.program(1))]);
      await both.run(opening);
      const [takes, reads] = await opening;
      // It keeps what it read, until it is told of something new.
      const kept = { mark: '', open: false };
      const follow = async (from: SealedLog): Promise<void> => {
        const mark = (await from.store.mark?.()) as string;
        const added = kept.mark && (await from.store.addedSince?.(kept.mark));
        if (!added || added.some((r) => r.id === id))
          kept.open = (await from.scan({ ids: [id] }))[0]?.entity === 'a';
        kept.mark = mark;
      };
      const taken = takes.accept(keys).catch(() => undefined);
      const followed = (async () => {
        for (let i = 0; i < 4; i++) await follow(reads);
      })();
      const most = seed % 3 === 0 ? Infinity : both.random(24);
      await both.run(Promise.all([taken, followed]), most);
      await followed;
      if (most < Infinity) await open(of);
      const last = follow(reads);
      await both.run(last);
      await last;
      expect(kept.open).toBe((await of.vault.get([id])).size === 1);
    },
  );
});
