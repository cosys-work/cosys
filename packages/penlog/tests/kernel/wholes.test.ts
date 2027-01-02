import { PenError, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { among, rowsIn } from '../../src/user/answer.ts';
import { slice } from '../../src/user/arrays.ts';
import { diffRecords, withDiffs } from '../../src/user/diff-records.ts';
import { containing, heads } from '../../src/user/modes.ts';
import { newestOf } from '../../src/user/newest.ts';
import { points } from '../../src/user/series.ts';
import { nearest } from '../../src/user/vectors.ts';
import { diffOf, isDiff } from '../../src/kernel/diff.ts';
import { memoryEngine } from '../../src/kernel/engine.ts';
import { kind, kindsOf } from '../../src/kernel/kinds.ts';
import { PenLog } from '../../src/kernel/open.ts';
import { memoryRemote } from '../../src/kernel/remote.ts';
import { SealedLog, type SealedLogOptions } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault, type Vault } from '../../src/kernel/vault.ts';
import { WHOLE_VERSION } from '../../src/kernel/wholes.ts';

const body = z.strictObject({
  name: z.string(),
  at: z.number(),
  cells: z.array(z.number().max(1e6)),
});
type Body = z.infer<typeof body>;
const Plate = kind('plate@1', { body, samples: [{ name: 'a', at: 0, cells: [] }, {}] });
const signer = (n: number) => signerOf(new Uint8Array(32).fill(n));
const open = (more: Partial<SealedLogOptions> = {}, as = withDiffs(Plate)) =>
  SealedLog.open({
    ...kindsOf([as]),
    engine: memoryEngine(),
    vault: memoryVault(),
    signer: signer(1),
    door: () => null,
    ...more,
  });

/** A door by which no version is kept when what it was made of goes. */
const keepsNone = (r: Rec) => (r.concept === WHOLE_VERSION ? 'not here' : null);

const SIZE = 40;
const first = (n: number): Body => ({
  name: `plate ${n}`,
  at: n * SIZE,
  cells: Array.from({ length: SIZE }, (_, i) => n * 10 + i / 2),
});
const changed = (b: Body, by: number): Body => ({
  ...b,
  cells: b.cells.map((x, i) => (i === by ? -x - by : x)),
});
type Written = Parameters<SealedLog['append']>[0][number];
const draft = (n: number, stamp: number, held: unknown, target?: string): Written => ({
  ...{ concept: 'plate@1', entity: `p:${n}`, stamp, body: held as Rec['body'] },
  refs: target === undefined ? [] : [{ role: 'supersedes', target }],
});

/** Writes three versions of each thing, every version in a tile with its like: whole, or what changed. */
async function written(log: SealedLog, count: number, small: boolean): Promise<string[][]> {
  let bodies = Array.from({ length: count }, (_, n) => first(n));
  const ids = [await log.append(bodies.map((b, n) => draft(n, 1, b)))];
  for (const by of [3, 7]) {
    const last = ids[ids.length - 1] as string[];
    const next = bodies.map((b) => changed(b, by));
    ids.push(
      await log.append(next.map((b, n) => draft(n, by, small ? diffOf(bodies[n], b) : b, last[n]))),
    );
    bodies = next;
  }
  return ids;
}

/** What each reader makes of a log, with the records named by their thing and stamp. */
async function told(log: SealedLog) {
  const all = await log.scan({ concepts: ['plate@1'] });
  const names = new Map(all.map((r) => [r.id, `${r.entity} ${r.stamp}`]));
  const name = (id: string) => names.get(id);
  const bodies = (found: readonly Rec[]) =>
    found.map((r) => JSON.stringify([name(r.id), r.body])).sort();
  const near = { concept: 'plate@1', path: 'cells', to: changed(first(2), 7).cells, k: 5 };
  const axes = [{ path: 'at', size: SIZE }];
  const grid = { concept: 'plate@1', axes, cells: 'cells' };
  const line = { concept: 'plate@1', path: 'cells', step: 1 };
  const hits = async (q: object) =>
    (await nearest(log, { ...near, ...q })).value.map(({ id, distance }) => [name(id), distance]);
  return {
    scan: bodies(all),
    about: bodies(await log.scan({ concepts: ['plate@1'], entities: ['p:3', 'p:5'] })),
    where: bodies(
      [...rowsIn(await among(log, 'plate@1', { where: { name: 'plate 4' }, from: 2 }))].map(
        ([t, at]) => t.record(at),
      ),
    ),
    near: [await hits({}), await hits({ current: true }), await hits({ measure: 10_000 })],
    slice: [...(await slice(log, { ...grid, current: true }, [[10, 130]])).value.data],
    points: (await points(log, line)).value.map((p) => [name(p.id), p.at, p.value]).sort(),
    heads: bodies((await heads(log, { concept: 'plate@1', entity: 'p:1' })).value),
    newest: bodies((await newestOf(log).of('plate@1', 'p:1')).value),
    past: bodies((await newestOf(log).stamped('plate@1', 'p:1', 4)).value),
    json: bodies((await containing(log, 'plate@1', { name: 'plate 1' })).value),
  };
}

describe('a log whose versions hold only what changed', () => {
  it('tells every reader what one with whole versions does', async () => {
    const [small, flat] = [await open(), await open({}, Plate)];
    await written(small, 12, true);
    await written(flat, 12, false);
    const raw = await small.written.scan({ concepts: ['plate@1'] });
    expect(raw.filter((r) => isDiff(r.body))).toHaveLength(24);
    const right = await told(flat);
    expect([right.slice.includes(NaN), right.points.length]).toEqual([false, 36 * SIZE]);
    expect(await told(small)).toEqual(right);
    // As it stood before the last versions came.
    const all = await small.scan({ concepts: ['plate@1'] });
    expect(all.every((r) => (r.body as unknown as Body).cells.length === SIZE)).toBe(true);
  });

  it('keeps copies and notes that are as good, with little memory', async () => {
    const d = { engine: memoryEngine(), vault: memoryVault(), copies: memoryEngine() };
    await written(await open(d), 300, true);
    const flat = await open({}, Plate);
    await written(flat, 300, false);
    const right = await told(flat);
    for (let start = 0; start < 2; start++) {
      const log = await open({ ...d, memory: 20_000 });
      while (await log.warm());
      expect(await told(log)).toEqual(right);
      expect((await d.copies.range('k/')).length).toBe(3);
    }
  }, 60_000);

  it('closes what was made from a record that is redacted, and destroys the copies that say it', async () => {
    const d = { engine: memoryEngine(), vault: memoryVault(), copies: memoryEngine() };
    const keys = new Map<string, Uint8Array>();
    const vault: Vault = {
      ...d.vault,
      put: async (given) => {
        await d.vault.put(given);
        for (const [id, key] of given) keys.set(id, key);
      },
    };
    const log = await open({ ...d, vault, door: keepsNone });
    const ids = await written(log, 300, true);
    const [[one = ''] = [], [two = ''] = [], [three = ''] = []] = ids;
    const copies = () => [...keys.keys()].filter((k) => k.startsWith('copy '));
    while (await log.warm());
    const made = copies();
    expect(made).toHaveLength(3);
    const before = newestOf(log);
    const at = await log.point();
    expect((await before.of('plate@1', 'p:0')).value[0]?.id).toBe(three);

    await log.redact([two], { stamp: 9 });
    // The tile of the last versions holds no redacted record, and its copy said what one of them did.
    expect((await d.vault.get(made)).size).toBe(1);
    for (const view of [log, await open(d), await open({ ...d, memory: 20_000 })]) {
      while (await view.warm());
      const found = await view.scan({ concepts: ['plate@1'] });
      const closed = found.filter((r) => Object.hasOwn(r.body as object, '@redacted'));
      expect(closed.map((r) => [r.id, r.entity]).sort()).toEqual(
        [
          [two, ''],
          [three, ''],
        ].sort(),
      );
      expect((await view.lostOf('plate@1')).redacted).toEqual([two, three].sort());
      const q = { concept: 'plate@1', path: 'cells', to: changed(first(0), 3).cells, k: 900 };
      const hits = (await nearest(view, q)).value.map((x) => x.id);
      expect([hits.length, hits.includes(one), hits.includes(three)]).toEqual([898, true, false]);
      expect(await view.explain(three)).toMatchObject({ state: 'redacted', base: two });
      expect(await view.explain(one)).toMatchObject({ state: 'open' });
    }
    expect((await before.of('plate@1', 'p:0')).value).toEqual([]);
    const since = await before.since('plate@1', at);
    expect(since.closed).toEqual([two, three].sort());
    // Copies were made again, and each start finds them.
    const now = [...(await d.vault.get(copies())).keys()].sort();
    // None of the tile with a version that is closed by its base, which may still open.
    expect(now).toHaveLength(2);
    await open(d);
    expect([...(await d.vault.get(copies())).keys()].sort()).toEqual(now);
  });

  it('opens a version when what it was made of comes, or its key does', async () => {
    const [here, sent] = [await open({ door: keepsNone }), memoryRemote()];
    const old = first(0);
    const mid = changed(old, 3);
    const [one = ''] = await here.append([draft(0, 1, old)]);
    await here.push(sent);
    const before = await sent.list();
    const [two = ''] = await here.append([draft(0, 3, diffOf(old, mid), one)]);
    await here.push(sent);
    const tile = (await sent.list()).find((x) => !before.includes(x));
    const [three = ''] = await here.append([draft(0, 7, diffOf(mid, changed(mid, 7)), two)]);
    await here.push(sent);
    // A mailbox in which one tile has not come yet.
    const all = await sent.list();
    const late = await open({ signer: signer(2), copies: memoryEngine() });
    const partial = {
      list: async () => all.filter((x) => x !== tile),
      get: (name: string) => sent.get(name),
      nameOf: (x: string) => sent.nameOf(x),
    };
    await late.pull(partial);
    await late.accept(await here.keys([one, two, three]));
    const asked = () => late.scan({ ids: [three] });
    const newest = newestOf(late);
    expect((await asked())[0]?.body).toEqual({ '@sealed': true, '@base': two });
    expect(await late.explain(three)).toMatchObject({ state: 'sealed', base: two });
    expect((await newest.of('plate@1', 'p:0')).value.map((r) => r.id)).toEqual([one]);
    let told = 0;
    late.onLost(() => told++);
    await late.pull(sent);
    expect(told).toBeGreaterThan(0);
    // The record came, and its key had been refused, as nobody knew it.
    await late.accept(await here.keys([two]));
    expect((await asked())[0]?.body).toEqual(changed(mid, 7));
    expect((await newest.of('plate@1', 'p:0')).value.map((r) => r.id)).toEqual([three]);
    // A key moved on closes it here, and is told as a move.
    await here.move([one], { stamp: 9, to: signer(3).author });
    await here.handed([one]);
    expect((await here.scan({ ids: [three] }))[0]?.body).toMatchObject({ '@base': one });
    expect((await here.lostOf('plate@1')).moved).toEqual([one, two, three].sort());
    expect(await here.explain(three)).toMatchObject({ state: 'moved', to: [signer(3).author] });
  });

  it('shows one that does not fit as not valid, and holds it to the schema', async () => {
    const log = await open();
    const [one = ''] = await log.append([draft(0, 1, first(0))]);
    const bad = await log.append([
      draft(0, 2, { '@diff': { cells: [[['cells'], 1, [5000], [1]]] } }, one),
      draft(0, 3, { '@diff': { cells: [[['cells'], 1, [0], [1e7]]] } }, one),
    ]);
    for (const id of bad) expect(await log.explain(id)).toMatchObject({ state: 'invalid' });
    expect((await log.scan({ entities: ['p:0'] })).map((r) => r.id)).toEqual([one]);
    const other = await open({}, Plate);
    expect(() => diffRecords(other, withDiffs(Plate))).toThrow('kindsOf');
    await expect(
      PenLog.open({ ...kindsOf([withDiffs(Plate)]), engine: memoryEngine(), door: () => null }),
    ).rejects.toThrow(PenError);
  });
});
