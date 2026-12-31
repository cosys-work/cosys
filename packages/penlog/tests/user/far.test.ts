import { bytesToHex, sha256Bytes } from '@cosys/crypto';
import { gen, mulberry32, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { memoryEngine, type Engine } from '../../src/kernel/engine.ts';
import { Log } from '../../src/kernel/log.ts';
import { SealedLog, type Draft } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault, type Vault } from '../../src/kernel/vault.ts';
import { anything } from '../../src/testing.ts';
import { alike, EMBEDDING, similar, type Embedder } from '../../src/user/embeddings.ts';
import { nearest, within, type Metric, type VectorQuery } from '../../src/user/vectors.ts';

const SIZE = 24;
const METRICS: readonly Metric[] = ['l2', 'cosine', 'dot'];
const signerNamed = (name: string) => signerOf(sha256Bytes(new TextEncoder().encode(name)));

/** The engine, counting what is read of it, and giving it as the drivers of Node do. */
function counted(engine: Engine): Engine & { readonly seen: string[] } {
  const seen: string[] = [];
  return {
    ...engine,
    seen,
    read: async (keys) => {
      const found = await engine.read(keys);
      seen.push(...keys.filter((_, i) => found[i]));
      return found.map((x) => x && Buffer.from(x));
    },
  };
}
const among = (seen: readonly string[], letter: string): number =>
  seen.filter((k) => k.startsWith(`${letter}/`)).length;

/** Vectors around a few places, as embeddings of alike texts are. */
function places(r: () => number, spread = 0.2): () => number[] {
  const middles = Array.from({ length: 12 }, () => Array.from({ length: SIZE }, () => r() * 2 - 1));
  return () => {
    const middle = gen.pick(middles)(r);
    return middle.map((x) => Math.fround(x + (r() - 0.5) * spread));
  };
}
const bodyOf = (r: () => number, one: () => number[]): Rec['body'] => {
  const kind = r();
  // Some have none, one of another length, only zeros, or numbers that 32 bits do not hold.
  if (kind < 0.04) return { note: 'none' };
  if (kind < 0.08) return { v: [1, 2, 3] };
  if (kind < 0.12) return { v: new Array<number>(SIZE).fill(0) };
  if (kind < 0.16) return { v: one().map((x) => x / 3) };
  return { v: one() };
};

/** The questions, each to be answered alike by a log that has memory for its tiles and one that has none. */
async function sameAnswers(
  a: Log | SealedLog,
  b: Log | SealedLog,
  r: () => number,
  one: () => number[],
  metrics = METRICS,
) {
  for (const metric of metrics)
    for (const more of [
      {},
      { current: true },
      { from: 40, until: 160 },
      { current: true, asOf: 120 },
      { asOf: 90 },
    ] as const) {
      const q: VectorQuery = { concept: 'place@1', path: 'v', to: one(), metric, ...more };
      const k = gen.int(1, 9)(r);
      const right = await nearest(a, { ...q, k });
      expect(await nearest(b, { ...q, k })).toEqual(right);
      expect(await nearest(b, { ...q, k, measure: 10_000 })).toEqual(right);
      for (const distance of [right.value[k - 1]?.distance ?? 1, 0.02, -1]) {
        const all = await within(a, { ...q, distance });
        expect(await within(b, { ...q, distance })).toEqual(all);
      }
    }
}

const draft = (v: readonly number[], stamp: number): Draft => ({
  concept: 'place@1',
  stamp,
  entity: 'e1',
  refs: [],
  body: { v },
});

/** A sealed log with tiles of so many vectors, larger than its memory, and what is to happen before its copies are read. */
async function sealed(
  r: () => number,
  one: () => number[],
  tiles: number,
  each: number,
  memory = 1,
) {
  const [engine, vault, kept] = [memoryEngine(), memoryVault(), memoryEngine()];
  const before = { read: async (_: readonly string[]): Promise<void> => undefined };
  const copies: Engine = {
    ...kept,
    read: async (keys) => {
      const found = await kept.read(keys);
      await before.read(keys);
      return found;
    },
  };
  const again = () =>
    SealedLog.open({
      content: anything,
      signer: signerNamed('ana'),
      door: () => null,
      shapes: { 'place@1': { v: { cells: 'f32', size: SIZE } } },
      memory,
      engine,
      vault,
      copies,
    });
  const log = await again();
  const vectors = Array.from({ length: tiles * each }, one);
  const ids: string[] = [];
  for (let i = 0; i < tiles; i++)
    ids.push(
      ...(await log.append(
        vectors.slice(i * each, (i + 1) * each).map((v, j) => draft(v, i * each + j)),
      )),
    );
  return { log, ids, vectors, before, again };
}

describe('vectors of a concept that does not fit in memory', () => {
  const drafts = (
    r: () => number,
    one: () => number[],
    ids: readonly string[],
    n: number,
    from: number,
  ): Draft[] =>
    Array.from({ length: n }, (_, i) => ({
      concept: 'place@1',
      stamp: from + i,
      entity: `e${i % 5}`,
      refs:
        ids.length > 0 && r() < 0.1 ? [{ role: 'supersedes', target: gen.pick([...ids])(r) }] : [],
      body: bodyOf(r, one),
    }));

  it('are searched in a plain log as if they did, without a tile being read again', async () => {
    const r = mulberry32(41);
    const one = places(r);
    const shapes = { 'place@1': { v: { cells: 'f32', size: SIZE } } } as const;
    const engine = counted(memoryEngine());
    const door = (): null => null;
    const large = new Log({ engine, door, shapes });
    const small = new Log({ engine, door, shapes, memory: 1 });
    const ids: string[] = [];
    for (let step = 0; step < 4; step++) {
      const some = drafts(r, one, ids, 60, step * 50).map((d, i) => ({
        ...d,
        author: 'ana',
        id:
          step === 0 ? `r${i}` : bytesToHex(sha256Bytes(new TextEncoder().encode(`${step} ${i}`))),
      }));
      await large.append(some);
      ids.push(...some.map((x) => x.id));
      if (step === 2) await large.cut('place@1');
      await sameAnswers(large, small, r, one);
    }
    engine.seen.length = 0;
    await nearest(small, { concept: 'place@1', path: 'v', to: one(), k: 3, measure: 3 });
    expect([among(engine.seen, 't'), among(engine.seen, 'w') > 0]).toEqual([0, true]);
    // What a record holds is not in the notes, so this one reads the tiles.
    const some = { concept: 'place@1', path: 'v', to: one(), k: 3, entity: 'e1' };
    expect(await nearest(small, some)).toEqual(await nearest(large, some));
  });

  it('are searched in a sealed log as if they did, through redactions, moves, cuts and keys', async () => {
    const r = mulberry32(8);
    const one = places(r);
    const device = { engine: memoryEngine(), vault: memoryVault(), copies: memoryEngine() };
    const start = (memory: number, d: { engine: Engine; vault: Vault; copies?: Engine }) =>
      SealedLog.open({
        content: anything,
        signer: signerNamed('ana'),
        door: () => null,
        shapes: { 'place@1': { v: { cells: 'f32', size: SIZE } } },
        memory,
        ...d,
      });
    const { engine, vault } = device;
    let log = await start(100_000, device);
    const ids: string[] = [];
    for (let step = 0; step < 10; step++) {
      const what = step % 5;
      const some = [gen.pick(ids.length ? ids : ['x'])(r)];
      if (step < 3) ids.push(...(await log.append(drafts(r, one, ids, 300, step * 50))));
      else if (what === 0) await log.redact(some, { stamp: 900 + step });
      else if (what === 1)
        await log.move(some, { stamp: 900 + step, to: signerNamed('bo').author });
      else if (what === 2) await log.cut('place@1');
      else if (what === 3)
        await log.redact([gen.pick(ids)(r)], { stamp: 900 + step }).catch(() => undefined);
      else ids.push(...(await log.append(drafts(r, one, ids, 20, 100))));
      const plain = await start(64 << 20, { engine, vault });
      if (r() < 0.5) log = await start(100_000, device);
      await sameAnswers(plain, log, r, one, [METRICS[step % 3] as Metric]);
    }
    // The notes are closed with the copy's key, and nothing in them can be read without it.
    const stored = await device.copies.range('n/');
    expect(stored.length).toBeGreaterThan(5);
    const text = stored.map(([k, v]) => k + Buffer.from(v).toString('latin1')).join();
    expect(ids.some((id) => text.includes(id))).toBe(false);
  }, 60_000);

  it('reads the vectors that may be near, and no others', async () => {
    const r = mulberry32(3);
    const one = places(r, 0.05);
    const engine = counted(memoryEngine());
    const shapes = { 'place@1': { v: { cells: 'f32', size: SIZE } } } as const;
    const door = (): null => null;
    const log = new Log({ engine, door, shapes, memory: 1 });
    const all = Array.from({ length: 6000 }, (_, i) => ({
      ...(drafts(r, one, [], 1, i)[0] as Draft),
      author: 'ana',
      id: `r${i}`,
      body: { v: one() },
    }));
    for (let i = 0; i < 6000; i += 2000) await log.append(all.slice(i, i + 2000));
    const q = { concept: 'place@1', path: 'v', to: one() };
    const { value } = await nearest(log, { ...q, k: 1 });
    const notes = async (work: () => Promise<unknown>): Promise<number> => {
      engine.seen.length = 0;
      await work();
      return engine.seen.filter((k) => k.startsWith('w/') && !k.endsWith('/0')).length;
    };
    const every = await notes(() => within(log, { ...q, distance: 1e9 }));
    const near = (value[0] as { distance: number }).distance;
    expect(every).toBeGreaterThan(30);
    expect(await notes(() => within(log, { ...q, distance: near / 4 }))).toBeLessThan(every / 3);
    expect(await notes(() => nearest(log, { ...q, k: 1, measure: 4 }))).toBeLessThanOrEqual(4);
  });

  it('leaves out what was corrected, though the correction is in another tile, later than asked, or redacted', async () => {
    const r = mulberry32(12);
    const one = places(r);
    const [to, better] = [one(), one()];
    const made = await sealed(r, one, 2, 300);
    const [old = ''] = await made.log.append([draft(to, 150)]);
    const [fix = ''] = await made.log.append([
      { ...draft(better, 5000), refs: [{ role: 'supersedes', target: old }] },
    ]);
    const q = { concept: 'place@1', path: 'v', to, until: 400, k: 1 };
    const id = async (more: object): Promise<string | undefined> =>
      (await nearest(made.log, { ...q, ...more })).value[0]?.id;
    expect(await id({})).toBe(old);
    expect(await id({ current: true })).not.toBe(old);
    expect(await id({ current: true, asOf: 4000 })).toBe(old);
    await made.log.redact([fix], { stamp: 6000 });
    expect(await id({ current: true })).not.toBe(old);
    expect(await id({ current: true, asOf: 4000 })).toBe(old);
  });

  it('gives nothing that was redacted since, also in a tile whose notes are only held in memory', async () => {
    const r = mulberry32(13);
    const one = places(r);
    const made = await sealed(r, one, 8, 300, 600_000);
    const [moved = '', gone = ''] = made.ids;
    await made.log.move([moved], { stamp: 9000, to: signerNamed('bo').author });
    const q = { concept: 'place@1', path: 'v', to: made.vectors[1] as number[], k: 1 };
    expect((await nearest(made.log, q)).value[0]?.id).toBe(gone);
    expect((await nearest(made.log, q)).value[0]?.id).toBe(gone);
    await made.log.redact([gone], { stamp: 9001 });
    expect((await nearest(made.log, q)).value[0]?.id).not.toBe(gone);
  }, 30_000);

  it.each(['/0', '/1'])(
    'starts again when content is redacted while notes %s are read',
    async (end) => {
      const r = mulberry32(14);
      const one = places(r);
      const made = await sealed(r, one, 2, 300);
      const [gone = ''] = made.ids;
      const q = { concept: 'place@1', path: 'v', to: made.vectors[0] as number[], k: 1 };
      expect((await nearest(made.log, q)).value[0]?.id).toBe(gone);
      const log = await made.again();
      let done = false;
      made.before.read = async (keys) => {
        if (done || !keys.some((k) => k.startsWith('n/') && k.endsWith('/0') === (end === '/0')))
          return;
        done = true;
        await log.redact([gone], { stamp: 9000 });
      };
      const { value } = await nearest(log, q);
      expect([done, value[0]?.id === gone]).toEqual([true, false]);
    },
  );

  it('and have few numbers are ruled out by what is known of them, and never wrongly', async () => {
    const r = mulberry32(15);
    for (const size of [1, 2, 7, 16]) {
      const engine = memoryEngine();
      const door = (): null => null;
      const [large, small] = [new Log({ engine, door }), new Log({ engine, door, memory: 1 })];
      const one = () => Array.from({ length: size }, () => r() * 2 - 1);
      await large.append(
        Array.from({ length: 1500 }, (_, i) => ({
          ...draft(one(), i),
          author: 'ana',
          id: `r${i}`,
        })),
      );
      for (const metric of METRICS)
        for (let i = 0; i < 12; i++) {
          const q = { concept: 'place@1', path: 'v', to: one(), metric, k: 1 + (i % 7) * 20 };
          expect(await nearest(small, q)).toEqual(await nearest(large, q));
        }
    }
  });

  it('that were made from texts are found by them', async () => {
    const r = mulberry32(6);
    const one = places(r);
    const engine = memoryEngine();
    const door = (): null => null;
    const [large, small] = [new Log({ engine, door }), new Log({ engine, door, memory: 1 })];
    const embedder: Embedder = { model: 'm-1', size: SIZE, embed: async () => [] };
    const rec = (
      id: string,
      concept: string,
      stamp: number,
      body: Rec['body'],
      refs: Rec['refs'] = [],
    ): Rec => ({
      id,
      concept,
      author: 'ana',
      stamp,
      entity: `e${stamp % 3}`,
      refs,
      body,
    });
    const records: Rec[] = [];
    for (let i = 0; i < 120; i++) {
      records.push(rec(`n${i}`, 'note@1', i, { text: `note ${i}` }));
      for (let part = 0; part < 1 + (i % 3); part++)
        records.push(
          rec(
            `v${i}.${part}`,
            EMBEDDING,
            i,
            { model: i % 10 === 0 ? 'm-2' : 'm-1', of: 'note@1', part, v: one() },
            [{ role: 'made-from', target: `n${i}` }],
          ),
        );
    }
    // A note that is not held here, a note that was corrected, and an embedding that was.
    records.splice(
      records.findIndex((x) => x.id === 'n7'),
      1,
    );
    records.push(
      rec('n200', 'note@1', 200, { text: 'new' }, [{ role: 'supersedes', target: 'n8' }]),
    );
    records.push(
      rec('v9.new', EMBEDDING, 9, { model: 'm-1', of: 'note@1', part: 0, v: one() }, [
        { role: 'made-from', target: 'n9' },
        { role: 'supersedes', target: 'v9.0' },
      ]),
    );
    await large.append(records);
    for (const more of [
      {},
      { current: true },
      { entity: 'e1' },
      { asOf: 50 },
      { from: 20, until: 90 },
    ])
      for (let i = 0; i < 4; i++) {
        const q = { embedder, concept: 'note@1', like: one(), ...more };
        const right = await similar(large, { ...q, k: 12 });
        expect(right.value).toHaveLength(12);
        expect(await similar(small, { ...q, k: 12 })).toEqual(right);
        const distance = right.value[4]?.distance as number;
        const all = await alike(large, { ...q, distance });
        expect(await alike(small, { ...q, distance })).toEqual(all);
      }
  });
});
