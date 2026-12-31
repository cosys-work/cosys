import type { Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { Log, MADE_FROM } from '../../src/kernel/log.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';
import { anything, graphLaws } from '../../src/testing.ts';
import { LogGraph, memoryGraph } from '../../src/user/graph.ts';

const door = (): null => null;
const rec = (id: string, refs: Rec['refs'], concept = 'c@1'): Rec => ({
  id,
  concept,
  author: 'a',
  stamp: 0,
  entity: 'e',
  refs,
  body: {},
});
const from = (target: string) => ({ role: MADE_FROM, target });

describe('a graph that follows a log', () => {
  it('keeps the laws in memory', () => graphLaws(async () => memoryGraph()));

  it('says what a record came from and what it affects, as the log grows', async () => {
    const log = new Log({ engine: memoryEngine(), door });
    const graph = memoryGraph();
    const links = new LogGraph({ log, graph });
    // The last is made from one not here yet.
    await log.append([
      rec('b', [from('a'), { role: 'about', target: 'x' }]),
      rec('c', [from('b')]),
    ]);
    const why = { ids: ['c'], way: 'out', roles: [MADE_FROM] } as const;
    expect(await links.reach(why)).toEqual({
      standing: 'settled',
      value: ['a', 'b'],
      redacted: [],
      moved: [],
    });
    await log.append([rec('a', [from('z')], 'd@1')]);
    await log.cut('c@1');
    expect((await links.reach(why)).value).toEqual(['a', 'b', 'z']);
    expect((await links.lineage(why)).value).toEqual([
      { from: 'a', role: MADE_FROM, to: 'z' },
      { from: 'b', role: MADE_FROM, to: 'a' },
      { from: 'c', role: MADE_FROM, to: 'b' },
    ]);
    expect((await links.reach({ ids: ['z'], way: 'in' })).value).toEqual(['a', 'b', 'c']);
    expect((await links.links({ ids: ['b'], way: 'out', roles: ['about'] })).value).toHaveLength(1);
    // Another that asks the same graph copies nothing again.
    const again = new LogGraph({
      log,
      graph: { ...graph, take: () => Promise.reject(new Error()) },
    });
    expect((await again.reach(why)).value).toEqual(['a', 'b', 'z']);
    const some = new LogGraph({ log, graph: memoryGraph(), concepts: ['c@1'] });
    expect((await some.reach(why)).value).toEqual(['a', 'b']);
  });

  it('answers as of a point what a log that stopped there does, through a cut', async () => {
    const log = new Log({ engine: memoryEngine(), door });
    const stopped = new Log({ engine: memoryEngine(), door });
    const first = [rec('b', [from('a')]), rec('c', [from('b')])];
    for (const one of first) for (const l of [log, stopped]) await l.append([one]);
    const point = await log.point();
    await log.append([rec('a', [from('z')]), rec('d', [from('c')])]);
    await log.cut('c@1');
    const past = new LogGraph({ log: await log.asOf(point), graph: memoryGraph() });
    const then = new LogGraph({ log: stopped, graph: memoryGraph() });
    for (const way of ['out', 'in'] as const)
      for (const id of ['a', 'b', 'c', 'd', 'z']) {
        const q = { ids: [id], way };
        expect(await past.links(q)).toEqual(await then.links(q));
        expect(await past.reach(q)).toEqual(await then.reach(q));
        expect(await past.lineage(q)).toEqual(await then.lineage(q));
      }
    expect((await past.reach({ ids: ['a'], way: 'in' })).value).toEqual(['b', 'c']);
    expect((await past.reach({ ids: ['c'], way: 'out' })).value).toEqual(['a', 'b']);
  });

  it('follows the past of a sealed log, with what was redacted since', async () => {
    const signer = signerOf(new Uint8Array(32).fill(5));
    const vault = memoryVault();
    const log = await SealedLog.open({
      content: anything,
      engine: memoryEngine(),
      vault,
      signer,
      door,
    });
    const step = async (stamp: number, on?: string) => {
      const refs = on === undefined ? [] : [from(on)];
      const [id] = await log.append([{ concept: 'c@1', stamp, entity: 'e', refs, body: {} }]);
      return id as string;
    };
    const a = await step(1);
    const b = await step(2, a);
    const point = await log.point();
    await step(3, b);
    await log.redact([a], { stamp: 4 });
    const past = new LogGraph({ log: await log.asOf(point), graph: memoryGraph() });
    expect((await past.lineage({ ids: [a], way: 'in' })).value).toEqual([
      { from: b, role: MADE_FROM, to: a },
    ]);
  });
});
