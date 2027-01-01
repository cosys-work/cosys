import { generateSigningKey } from '@cosys/crypto';
import { gen, mulberry32, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { Log } from '../../src/kernel/log.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';
import { anything } from '../../src/testing.ts';
import type { Shapes } from '../../src/kernel/tile.ts';
import { streamed } from '../../src/user/follow.ts';
import { agentTools } from '../../src/user/tools.ts';
import { buckets, changes, latest, matched, moving, points, windows } from '../../src/user/series.ts';

const door = () => null;
const open = (shapes: Shapes = {}): Log => new Log({ engine: memoryEngine(), door, shapes });
const rec = (id: string, entity: string, stamp: number, body: Rec['body']): Rec => ({
  id,
  concept: 'level@1',
  author: 'ana',
  stamp,
  entity,
  refs: [],
  body,
});

function shuffled<T>(xs: readonly T[], seed: number): T[] {
  const r = mulberry32(seed);
  return xs
    .map((x) => [r(), x] as const)
    .sort(([a], [b]) => a - b)
    .map(([, x]) => x);
}

/** Two instruments with a number every 5, one by one and in stretches of any length. */
function recorded(seed: number): { alone: Rec[]; stretched: Rec[] } {
  const r = mulberry32(seed);
  const alone: Rec[] = [];
  const stretched: Rec[] = [];
  for (const e of ['a', 'b']) {
    const values = Array.from({ length: 90 }, () => gen.int(-20, 20)(r) / 4);
    const at = (i: number): number => i * 5 + (e === 'a' ? 0 : 2);
    values.forEach((v, i) => alone.push(rec(`${e}${i}`, e, at(i), { v })));
    for (let i = 0; i < values.length;) {
      const n = gen.pick([1, 2, 7, 30])(r);
      const v = values.slice(i, i + n);
      i += v.length;
      // A stretch may also be a single number, with or without a list around it.
      const body =
        v.length === 1 && gen.pick([true, false])(r) ? { v: v[0] as number } : { v, step: 5 };
      stretched.push(rec(`${e}s${i}`, e, at(i - 1), body));
    }
  }
  return { alone, stretched };
}

const plain = <T>(xs: readonly T[]): unknown =>
  JSON.parse(JSON.stringify(xs, (k, v) => (k === 'id' || k === 'place' ? undefined : v)));

describe('a series recorded in stretches', () => {
  it('answers as the same numbers do one by one', async () => {
    for (const seed of [1, 2, 3, 4]) {
      const { alone, stretched } = recorded(seed);
      const one = open({ 'level@1': { v: 'real' } });
      await one.append(alone);
      const many = open({ 'level@1': { step: 'int' } });
      for (const s of shuffled(stretched, seed)) await many.append([s]);
      const times = [{}, { from: 33, to: 201 }, { from: 200 }, { to: 12 }, { from: 61, to: 63 }];
      for (const time of times)
        for (const who of [{}, { entity: 'b' }]) {
          const q = { concept: 'level@1', path: 'v', ...time, ...who };
          for (const step of [{ step: 'step' }, { step: 5, longest: 145 }]) {
            const s = { ...q, ...step };
            const both = async <T>(ask: (l: Log, x: typeof q) => Promise<{ value: T[] }>) => {
              const [x, y] = [await ask(one, q), await ask(many, s)];
              expect(plain(y.value)).toEqual(plain(x.value));
            };
            await both(points);
            await both((l, x) => buckets(l, { ...x, every: 40, offset: 7 }));
            await both((l, x) => windows(l, { ...x, every: 40, percentiles: [50, 90] }));
            await both(latest);
            await both((l, x) => changes(l, { ...x, per: 10 }));
            await both((l, x) => moving(l, { ...x, over: 60 }));
            await both((l, x) => matched(l, { left: x, right: { ...x, entity: 'a' } }));
          }
        }
    }
  });

  it('says which number of the stretch it is, and leaves out what has no time or no value', async () => {
    const log = open();
    await log.append([
      rec('x', 'a', 100, { v: [1, 2, 3], step: 0.5 }),
      rec('no-step', 'a', 101, { v: [1, 2] }),
      rec('backwards', 'a', 102, { v: [1, 2], step: -1 }),
      rec('text', 'a', 103, { v: ['1', 2], step: 1 }),
      rec('none', 'a', 104, { v: [], step: 1 }),
    ]);
    const q = { concept: 'level@1', path: 'v', step: 'step' };
    expect((await points(log, q)).value).toEqual([
      { id: 'x', place: 0, entity: 'a', at: 99, value: 1 },
      { id: 'x', place: 1, entity: 'a', at: 99.5, value: 2 },
      { id: 'x', place: 2, entity: 'a', at: 100, value: 3 },
    ]);
    // Without a step nothing says when the numbers were, so the lists are passed over.
    expect((await points(log, { concept: 'level@1', path: 'v' })).value).toEqual([]);
  });
});

it('an agent reads a stretch as a series, and is not shown all of it as a record', async () => {
  const log = open();
  await log.append([rec('x', 'a', 60_000, { v: [1, 2, 6], step: 1000 })]);
  const about = 'The level.';
  const fields = { v: { type: 'number', about, step: 'step' } } as const;
  const tools = agentTools({ log, concepts: { 'level@1': { about, fields } } });
  const ask = async (name: string, more = {}) => {
    const tool = tools.find((t) => t.name === name);
    const { text } = (await tool?.call({ concept: 'level@1', ...more })) as { text: string };
    return (JSON.parse(text) as { results: unknown }).results;
  };
  expect(await ask('latest_values', { field: 'v' })).toMatchObject([{ value: 6 }]);
  expect(await ask('value_changes', { field: 'v' })).toMatchObject([{ change: 1 }, { change: 4 }]);
  expect(await ask('find_records')).toMatchObject([{ fields: { v: { numbers: 3, last: 6 } } }]);
});

describe('a series followed as it is recorded', () => {
  it('gives each point once, and together what a fresh read gives', async () => {
    const { stretched } = recorded(9);
    const log = open();
    const q = { concept: 'level@1', path: 'v', step: 'step', entity: 'a' };
    const following = streamed(log, (fresh) => points(fresh, q));
    expect(await following.next()).toMatchObject({ anew: true, value: [] });
    const shown: string[] = [];
    const told = (xs: readonly object[]) => xs.map((x) => JSON.stringify(x));
    for (const s of shuffled(stretched, 9)) {
      await log.append([s]);
      const { anew, value } = await following.next();
      expect(anew).toBe(false);
      expect(value.every((p) => p.id === s.id)).toBe(true);
      shown.push(...told(value));
    }
    expect((await following.next()).value).toEqual([]);
    expect(shown.sort()).toEqual(told((await points(log, q)).value).sort());
  });

  it('begins again when content was taken away, also in the middle of a read', async () => {
    const log = await SealedLog.open({
      engine: memoryEngine(),
      vault: memoryVault(),
      signer: signerOf(generateSigningKey()),
      door,
      content: anything,
    });
    const ids = await log.append(
      [1, 2, 3].map((n) => ({
        concept: 'level@1',
        entity: 'a',
        stamp: n,
        refs: [],
        body: { v: n },
      })),
    );
    const q = { concept: 'level@1', path: 'v' };
    let meanwhile = async (): Promise<unknown> => undefined;
    const following = streamed(log, async (fresh) => {
      const found = await points(fresh, q);
      await meanwhile();
      return found;
    });
    const next = async () => {
      const { anew, value } = await following.next();
      return [anew, value.map((p) => p.value)];
    };
    expect(await next()).toEqual([true, [1, 2, 3]]);
    await log.redact([ids[0] as string], { stamp: 10 });
    expect(await next()).toEqual([true, [2, 3]]);
    expect(await next()).toEqual([false, []]);
    let once = true;
    meanwhile = async () => {
      if (once) await log.redact([ids[1] as string], { stamp: 11 });
      once = false;
    };
    expect(await next()).toEqual([true, [3]]);
  });
});
