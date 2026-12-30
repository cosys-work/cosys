import type { Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { Log, MADE_FROM } from '../../src/kernel/log.ts';
import { graphLaws } from '../../src/testing.ts';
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
});
