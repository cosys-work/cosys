/** The records of some entities, found by the rows that each open tile has for them: the same as a pass over every record. */
import { sha256Bytes } from '@cosys/crypto';
import { mulberry32, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import type { Table } from '../../src/user/table.ts';
import { withViews } from '../../src/user/views.ts';
import { anything } from '../../src/testing.ts';
import { memoryEngine } from '../../src/kernel/engine.ts';
import { closedRows } from '../../src/kernel/log.ts';
import { memoryRemote } from '../../src/kernel/remote.ts';
import { SealedLog, type Draft } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';

const NAMES = ['a', 'b', 'c', 'd', ''];
const opened = (name: string) =>
  SealedLog.open({
    content: anything,
    engine: memoryEngine(),
    vault: memoryVault(),
    signer: signerOf(sha256Bytes(new TextEncoder().encode(name))),
    door: () => null,
  });
const DRAFT: Draft = { concept: 'reading@1', stamp: 0, entity: 'a', refs: [], body: { n: 0 } };
const view: Table = { concept: 'reading@1', columns: { n: { path: 'n', type: 'int' } } };

describe('the records of some entities', () => {
  it('are those of a pass over every record, in the same order, closed ones too', async () => {
    let [found, closed, repeats] = [0, 0, 0];
    for (let seed = 1; seed <= 8; seed++) {
      const random = mulberry32(seed);
      const upTo = (n: number): number => Math.floor(random() * n);
      const [log, other, remote] = [await opened('ana'), await opened('bo'), memoryRemote()];
      const ids: string[] = [];
      for (let write = 0; write < 8; write++) {
        const concept = upTo(4) === 0 ? 'note@1' : 'reading@1';
        const made = Array.from({ length: 1 + upTo(20) }, (_, n): Draft => ({
          ...{ concept, stamp: upTo(50), refs: [], body: { n } },
          entity: NAMES[upTo(NAMES.length)] as string,
        }));
        // What the other device wrote comes without its keys, and is closed here.
        if (upTo(4) === 0) await other.append(made);
        else ids.push(...(await log.append(made)));
        if (upTo(3) === 0 && ids.length > 0)
          await log.redact([ids[upTo(ids.length)] as string], { stamp: 60 });
        if (upTo(3) === 0) await log.cut('reading@1');
      }
      // The other packs this log's records with its own, so some tiles that come back repeat what is held here.
      await log.push(remote);
      await other.pull(remote);
      await log.append([{ ...DRAFT, stamp: 1 }]);
      await other.cut('reading@1');
      await other.push(remote);
      await log.pull(remote);
      for (const { tile, rows, closed: shut } of await log.parts(['reading@1']))
        if (rows.length + closedRows(shut).length < tile.count) repeats++;
      const all = await log.scan({ concepts: ['reading@1'] });
      const rows = withViews(log, { 'n@1': view });
      const shown = await rows.scan({ concepts: ['n@1'] });
      for (const entities of [['a'], ['b', 'a'], ['c', 'c'], [''], ['none'], NAMES]) {
        const mine = (r: Rec): boolean => entities.includes(r.entity);
        const got = await log.scan({ concepts: ['reading@1'], entities });
        expect(got).toEqual(all.filter(mine));
        expect(await rows.scan({ concepts: ['n@1'], entities })).toEqual(shown.filter(mine));
        found += got.length;
        closed += got.filter((r) => Object.keys(r.body as object)[0]?.startsWith('@')).length;
      }
    }
    expect(found).toBeGreaterThan(300);
    expect(repeats).toBeGreaterThan(0);
    expect(closed).toBeGreaterThan(10);
  }, 30_000);

  it('are read without a look at the others, once their tile is open', async () => {
    const log = await opened('ana');
    await log.append(
      Array.from({ length: 400 }, (_, n) => ({
        ...{ concept: 'reading@1', stamp: n, refs: [], body: { n } },
        entity: `e${n % 100}`,
      })),
    );
    await log.scan({ concepts: ['reading@1'], entities: ['e1'] });
    let looked = 0;
    const [part] = await log.parts(['reading@1']);
    if (!part) throw new Error('no tile');
    const { tile } = part;
    const entities = new Proxy(tile.entities, {
      get: (of, key) => {
        if (typeof key === 'string' && /^\d+$/.test(key)) looked++;
        return Reflect.get(of, key) as unknown;
      },
    });
    Object.defineProperty(tile, 'entities', { value: entities });
    const got = await log.scan({ concepts: ['reading@1'], entities: ['e7'] });
    expect(got.map((r) => r.stamp).sort((a, b) => a - b)).toEqual([7, 107, 207, 307]);
    expect(looked).toBeLessThan(20);
  });
});
