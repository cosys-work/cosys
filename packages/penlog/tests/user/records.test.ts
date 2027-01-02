import { mulberry32 } from '@cosys/meta';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';

import { records, type Seen } from '../../src/user/records.ts';
import { memoryEngine } from '../../src/kernel/engine.ts';
import { kind, kindsOf, type RecOf } from '../../src/kernel/kinds.ts';
import { NOT_YET, type DoorAnswer } from '../../src/kernel/log.ts';
import { memoryRemote } from '../../src/kernel/remote.ts';
import { SealedLog, type SealedLogOptions } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { decodeTile } from '../../src/kernel/tile.ts';
import { memoryVault } from '../../src/kernel/vault.ts';

const Reading = kind('reading@1', { body: z.object({ n: z.int() }), samples: [{ n: 1 }, {}] });
const Note = kind('note@1', { body: z.string(), samples: ['a', 1] });
type R = RecOf<{ n: number }>;
const signer = (n: number) => signerOf(new Uint8Array(32).fill(n));
const opened = (n = 1, more: Partial<SealedLogOptions> = {}) =>
  SealedLog.open({
    ...kindsOf([Reading, Note]),
    engine: memoryEngine(),
    vault: memoryVault(),
    signer: signer(n),
    door: () => null,
    ...more,
  });
const settled = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise((go) => setTimeout(go));
};
const one = (entity: string, n: number, stamp = n) => ({ entity, body: { n }, stamp });

describe('the records of a kind', () => {
  it('are saved, replaced and read by the names people expect', async () => {
    const log = await opened();
    const readings = records(log, Reading);
    expect((await readings.latest('a')).value).toBeNull();
    const first = await readings.add(one('a', 1));
    const second = await readings.replace(one('a', 2));
    await readings.addAll([one('b', 3), one('b', 4)]);
    const latest = await readings.latest('a');
    expectTypeOf(latest.value).toEqualTypeOf<R | null>();
    expect([latest.value?.id, latest.others, latest.standing]).toEqual([second, [], 'as-held']);
    expect(latest.point).toBe(await log.point());
    expect((await readings.history('a')).value.map((r) => r.id)).toEqual([first, second]);
    expect((await readings.all()).value.map((r) => r.body.n)).toEqual([1, 2, 3, 4]);
    expect((await readings.all({ entity: 'b' })).value).toHaveLength(2);
    // Two that nobody chose between: one is shown, and the other is named.
    const both = await readings.latest('b');
    expect([both.value?.body.n, both.others.map((r) => r.body.n)]).toEqual([4, [3]]);
    await readings.replace(one('b', 5));
    expect((await readings.latest('b')).others).toEqual([]);
  });

  it('are read as they were at a point, and brought up from one after a restart', async () => {
    const at = { engine: memoryEngine(), vault: memoryVault() };
    const before = await opened(1, at);
    const readings = records(before, Reading);
    await readings.addAll([one('a', 1), one('b', 1)]);
    const then = await before.snapshot('first');
    const start = await readings.latestSince(null);
    expect([...start.entities.keys()]).toEqual(['a', 'b']);
    await readings.replace(one('a', 2));
    const gone = await readings.add(one('c', 3));

    const again = records(await opened(1, at), Reading);
    const since = await again.latestSince(start.point);
    expect([...since.entities].map(([entity, x]) => [entity, x.value?.body.n])).toEqual([
      ['a', 2],
      ['c', 3],
    ]);
    expect((await again.latest('a', { at: then })).value?.body.n).toBe(1);
    expect((await again.latest('c', { at: then })).value).toBeNull();
    expect(await again.latest('a', { at: null })).toMatchObject({ value: null, point: null });
    await expect(again.latest('a', { at: '9.none' })).rejects.toThrow('not a point in this log');

    // One that was redacted is closed in the past too, and it is no longer known whom it was about.
    const log = await opened(1, at);
    const now = await log.point();
    await log.redact([gone], { stamp: 9 });
    const last = await records(log, Reading).latestSince(now);
    expect([last.entities.size, last.closed]).toEqual([0, [gone]]);
    expect(await records(log, Reading).latest('c', { at: now })).toMatchObject({
      ...{ value: null, redacted: [gone] },
    });
  });

  it('are read as of a stamp, where a correction that came late counts', async () => {
    const [here, there, sent] = [await opened(1), await opened(2), memoryRemote()];
    const readings = records(here, Reading);
    const first = await readings.add({ ...one('a', 1), stamp: 10 });
    await readings.replace({ ...one('a', 3), stamp: 30 });
    const body = async (asOf: number) => (await readings.latest('a', { asOf })).value?.body.n;
    expect([await body(9), await body(10), await body(29), await body(30)]).toEqual([
      ...[undefined, 1, 1, 3],
    ]);
    const held = await here.point();

    // Written at 20 on another device, and here only now.
    await here.push(sent);
    await there.pull(sent);
    const refs = [{ role: 'supersedes', target: first }];
    const late = await records(there, Reading).add({ ...one('a', 2), stamp: 20, refs });
    await there.push(sent);
    await here.pull(sent);
    await here.accept(await there.keys([late]));
    expect([await body(19), await body(20), await body(29)]).toEqual([1, 2, 2]);
    expect((await readings.latest('a', { at: held })).value?.body.n).toBe(3);
    await expect(readings.latest('a', { at: held, asOf: 20 } as never)).rejects.toThrow('not both');
  });

  it('are watched: what is told adds up to all that can be read, whatever happens', async () => {
    let hidden = 0;
    for (let seed = 0; seed < 5; seed++) {
      const r = mulberry32(seed);
      const below = (n: number): number => Math.floor(r() * n);
      const [ana, bina] = [await opened(1), await opened(2)];
      const logs = [ana, bina] as const;
      const mail = memoryRemote();
      const screens = [ana, bina].flatMap((log) =>
        [undefined, 'a'].map((entity) => {
          const rows = new Map<string, R>();
          let told = 0;
          const next = (seen: Seen<{ n: number }>): void => {
            told++;
            for (const id of seen.hidden) expect(rows.delete(id)).toBe(true);
            hidden += seen.hidden.length;
            for (const row of seen.shown) {
              expect(rows.has(row.id)).toBe(false);
              rows.set(row.id, row);
            }
          };
          const stop = records(log, Reading).watch(next, entity === undefined ? {} : { entity });
          return { log, entity, rows, stop, told: () => told };
        }),
      );
      const ids: string[] = [];
      for (let n = 0; n < 25; n++) {
        const at = below(2);
        const log = logs[at] as SealedLog;
        const other = logs[1 - at] as SealedLog;
        const readings = records(log, Reading);
        const entity = 'ab'[below(2)] as string;
        const some = ids[below(ids.length)];
        const what = below(7);
        if (what < 2 || some === undefined) ids.push(await readings.add(one(entity, n)));
        else if (what === 2) ids.push(await readings.replace(one(entity, n)));
        else if (what === 3) await log.redact([some], { stamp: n }).catch(() => undefined);
        else if (what === 4) await other.accept(await log.keys(ids));
        else if (what === 5) await log.cut('reading@1');
        else {
          await log.push(mail);
          await other.pull(mail);
        }
        if (below(3) === 0) await records(log, Note).add({ entity, body: 'x' });
        if (below(2) === 0) await settled();
      }
      await settled();
      for (const { log, entity, rows, stop, told } of screens) {
        const all = await records(log, Reading).all(entity === undefined ? {} : { entity });
        const sorted = [...rows.values()].sort(
          (a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : 1),
        );
        expect(sorted, `seed ${seed}`).toEqual(all.value);
        stop();
        const before = told();
        await records(log, Reading).add(one('a', 99));
        await settled();
        expect(told()).toBe(before);
      }
    }
    expect(hidden).toBeGreaterThan(0);
  });

  it('are watched as they come and go by a pull alone', async () => {
    const [ana, bina, remote] = [await opened(1), await opened(2), memoryRemote()];
    const id = await records(ana, Reading).add(one('a', 1));
    const keys = await ana.keys([id]);
    await ana.push(remote);
    await bina.pull(remote);
    await bina.accept(keys);
    const told: string[] = [];
    records(bina, Reading).watch(({ shown, hidden }) => {
      told.push(...shown.map((r) => `+${r.id}`), ...hidden.map((x) => `-${x}`));
    });
    await settled();
    await ana.redact([id], { stamp: 2 });
    await ana.push(remote);
    await bina.pull(remote);
    await settled();
    expect(told).toEqual([`+${id}`, `-${id}`]);
  });

  it('are watched on after a read that failed', async () => {
    const vault = memoryVault();
    let down = false;
    const log = await opened(1, {
      vault: {
        ...vault,
        get: async (ids) => {
          if (down) throw new Error('no disk');
          return vault.get(ids);
        },
      },
    });
    const readings = records(log, Reading);
    const seen: number[] = [];
    const failed: unknown[] = [];
    readings.watch((s) => seen.push(...s.shown.map((r) => r.body.n)), {
      failed: (e) => failed.push(e),
    });
    await settled();
    down = true;
    await readings.add(one('a', 1));
    await settled();
    expect([seen, failed.length]).toEqual([[], 1]);
    down = false;
    await readings.add(one('a', 2));
    await settled();
    expect(seen).toEqual([1, 2]);
  });
});

describe('explain', () => {
  it('tells apart all that can become of a record', async () => {
    const [ana, remote] = [await opened(1), memoryRemote()];
    let allowed: DoorAnswer = NOT_YET;
    const engine = memoryEngine();
    const open = () =>
      opened(2, {
        engine,
        ...kindsOf([Reading]),
        door: (r) => (r.stamp === 7 ? 'too old' : r.stamp === 8 ? allowed : null),
      });
    const bina = await open();
    const readings = records(ana, Reading);
    const sent = async (...given: Parameters<typeof readings.add>): Promise<string> => {
      const id = await readings.add(...given);
      await ana.push(remote);
      return id;
    };
    const codeOf = async (id: string) => (await bina.explain(id)).state;

    const fine = await sent(one('a', 1));
    const [gone, away] = [await sent(one('a', 2)), await sent(one('a', 3))];
    const other = await records(ana, Note).add({ entity: 'a', body: 'x', stamp: 4 });
    await ana.push(remote);
    const later = await readings.add(one('b', 5));
    const naming = await records(ana, Reading).replace(one('b', 6));
    // Only the tile that names it is sent.
    const all = memoryRemote();
    await ana.push(all);
    for (const tile of await all.list()) {
      const bytes = (await all.get(tile)) as Uint8Array;
      if (decodeTile(bytes).ids.includes(naming)) await remote.put(tile, bytes);
    }
    const refused = memoryRemote();
    const [old, soon] = [await readings.add(one('c', 7)), await readings.add(one('c', 8))];
    await ana.push(refused);

    await bina.pull(remote);
    expect(await codeOf(fine)).toBe('sealed');
    expect(await bina.explain(fine)).toMatchObject({ author: signer(1).author });
    await bina.accept(await ana.keys([fine, gone, away, other]));
    expect(await codeOf(fine)).toBe('open');
    expect(await bina.explain(other)).toMatchObject({
      state: 'invalid',
      why: 'its concept is not known here',
    });
    expect(await bina.explain(later)).toMatchObject({ state: 'awaited', namedBy: [naming] });

    await ana.redact([gone], { stamp: 9 });
    await ana.move([away], { stamp: 9, to: 'archive' });
    await ana.push(remote);
    await bina.pull(remote);
    expect(await bina.explain(gone)).toMatchObject({
      state: 'redacted',
      by: [{ author: signer(1).author, stamp: 9 }],
    });
    expect(await bina.explain(away)).toMatchObject({ state: 'moved', to: ['archive'] });

    await bina.pull(refused);
    expect(await bina.explain(old)).toMatchObject({ state: 'refused', why: 'too old' });
    expect(await codeOf(soon)).toBe('waiting');
    allowed = null;
    await bina.pull(refused);
    expect(await codeOf(soon)).toBe('sealed');
    expect(await codeOf('ff'.repeat(32))).toBe('unknown');
  });

  it('does not take a forged record for the one whose id it bears', async () => {
    const [ana, bina] = [await opened(1), await opened(2)];
    const id = await records(ana, Reading).add(one('a', 1));
    const [real] = await ana['log'].scan({ ids: [id] });
    const forged = { ...real, stamp: 2 } as Parameters<(typeof bina)['log']['append']>[0][number];
    await expect(bina['log'].append([forged])).rejects.toThrow('its id is not the hash');
    expect((await bina.explain(id)).state).toBe('unknown');
  });
});
