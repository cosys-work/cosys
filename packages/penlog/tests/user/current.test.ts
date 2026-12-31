import { sha256Hex } from '@cosys/crypto';
import { gen, mulberry32, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { Log } from '../../src/kernel/log.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';
import { anything } from '../../src/testing.ts';
import { extremes, product, slice, sums, type Grid } from '../../src/user/arrays.ts';
import { alike, similar, EMBEDDING, embeddingsFor, type Embedder } from '../../src/user/embeddings.ts';
import { latest, windows } from '../../src/user/series.ts';
import { cutOf } from '../../src/user/table.ts';
import { nearest, within } from '../../src/user/vectors.ts';

const door = (): null => null;
const rec = (
  id: string,
  stamp: number,
  body: Rec['body'],
  corrects: readonly string[] = [],
): Rec => ({
  id,
  concept: 'c@1',
  author: 'ana',
  stamp,
  entity: 'e',
  refs: corrects.map((target) => ({ role: 'supersedes', target })),
  body,
});
const ids = (xs: readonly { readonly id: string }[]): string[] => xs.map((x) => x.id).sort();

/** The records a reader should see: a plain reading of what the words say. */
const seen = (all: readonly Rec[], asOf = Infinity): Rec[] => {
  const then = all.filter((r) => r.stamp <= asOf);
  const old = new Set(then.flatMap((r) => r.refs.map((x) => x.target)));
  return then.filter((r) => !old.has(r.id));
};

/** Random records of which a third correct an earlier or a later one, in tiles of several sizes. */
const world = async (seed: number, bodyOf: (r: () => number) => Rec['body']) => {
  const r = mulberry32(seed);
  const all = Array.from({ length: 60 }, (_, i) =>
    rec(
      `r${i}`,
      gen.int(0, 50)(r),
      bodyOf(r),
      r() < 0.35 ? [`r${gen.int(0, 59)(r)}`].filter((x) => x !== `r${i}`) : [],
    ),
  );
  const log = new Log({ engine: memoryEngine(), door });
  for (let i = 0; i < all.length;) {
    const n = gen.int(1, 20)(r);
    await log.append(all.slice(i, i + n));
    i += n;
  }
  return { r, all, log };
};

describe('a correction', () => {
  it('takes the place of a vector, now and as of a time', async () => {
    for (let seed = 1; seed <= 20; seed++) {
      const { all, log } = await world(seed, (r) => ({ v: [r(), r(), r()] }));
      const q = { concept: 'c@1', path: 'v', to: [0.5, 0.5, 0.5] };
      for (const asOf of [undefined, 10, 25, 50]) {
        const at = asOf === undefined ? {} : { asOf };
        const right = ids(seen(all, asOf));
        const near = await nearest(log, { ...q, ...at, k: 100, current: true });
        expect(ids(near.value)).toEqual(right);
        const by = await within(log, { ...q, ...at, distance: 9, current: true });
        expect(by.standing).toBe('as-held');
        expect(ids(by.value)).toEqual(right);
        // Without `current` it is every version by then, and that only grows.
        const every = await within(log, { ...q, ...at, distance: 9 });
        expect(every.standing).toBe('settled');
        expect(ids(every.value)).toEqual(ids(all.filter((x) => x.stamp <= (asOf ?? Infinity))));
      }
    }
  });

  it('does not wait among the likely ones of a quick search', async () => {
    const { all, log } = await world(3, (r) => ({ v: Array.from({ length: 16 }, () => r()) }));
    const q = {
      concept: 'c@1',
      path: 'v',
      to: Array<number>(16).fill(0.5),
      current: true,
    } as const;
    const right = new Set(ids(seen(all)));
    const found = (await nearest(log, { ...q, k: 5, measure: 5 })).value;
    expect(found).toHaveLength(5);
    expect(found.filter((x) => !right.has(x.id))).toEqual([]);
  });

  it('takes the place of a block of an array, and leaves no gap', async () => {
    const g: Grid = { concept: 'c@1', axes: [{ path: 'at', size: 2 }], cells: 'v' };
    const box = [[0, 4]] as const;
    const log = new Log({ engine: memoryEngine(), door });
    await log.append([
      rec('a', 1, { at: 0, v: [1, 2] }),
      rec('b', 1, { at: 2, v: [3, 40] }),
      rec('c', 5, { at: 2, v: [3, 4] }, ['b']),
    ]);
    const cells = async (more: object) => [
      ...(await slice(log, { ...g, ...more }, box)).value.data,
    ];
    expect(await cells({})).toEqual([1, 2, 3, NaN]);
    expect(await cells({ current: true })).toEqual([1, 2, 3, 4]);
    expect(await cells({ current: true, asOf: 4 })).toEqual([1, 2, 3, 40]);
    expect(await cells({ asOf: 4 })).toEqual([1, 2, 3, 40]);
    const now = { ...g, current: true } as const;
    expect(await slice(log, now, box)).toMatchObject({
      standing: 'as-held',
      value: { missing: 0, contested: [] },
    });
    expect(await extremes(log, now, box)).toMatchObject({
      standing: 'as-held',
      value: { least: 1, greatest: 4 },
    });
    expect((await extremes(log, g, box)).value?.greatest).toBe(40);
    const sum = await sums(log, now, box, [0]);
    expect(sum).toMatchObject({ value: { missing: 0 }, cut: { size: 2 } });
    expect([...sum.value.data]).toEqual([10]);
    // One array now, times the same one as it was.
    const then = { ...now, asOf: 4 };
    const both = await product(log, { grid: now, box }, { grid: then, box }, [[0, 0]]);
    expect([...both.value.data]).toEqual([1 + 4 + 9 + 160]);
    expect(both.cut.size).toBe(3);
    // Two people corrected it apart, so the cell where they differ is unknown again.
    await log.append([rec('d', 6, { at: 2, v: [3, 5] }, ['b'])]);
    const two = await slice(log, now, box);
    expect([...two.value.data]).toEqual([1, 2, 3, NaN]);
    expect(two.value.contested).toEqual([['c', 'd']]);
    // A correction can move a block away, also out of the box that is read.
    await log.append([rec('m', 7, { at: 90, v: [3, 5] }, ['c', 'd'])]);
    expect(await cells({ current: true })).toEqual([1, 2, NaN, NaN]);
  });

  it('holds for arrays under any mix of corrections', async () => {
    const g: Grid = { concept: 'c@1', axes: [{ path: 'at', size: 2 }], cells: 'v' };
    for (let seed = 1; seed <= 20; seed++) {
      const { all, log } = await world(seed, (r) => ({
        at: gen.int(0, 20)(r),
        v: [gen.int(0, 2)(r), gen.int(0, 2)(r)],
      }));
      for (const asOf of [undefined, 20]) {
        const want = Array.from({ length: 22 }, (_, i) => {
          const given = seen(all, asOf).flatMap((x) => {
            const { at, v } = x.body as { at: number; v: number[] };
            return i === at || i === at + 1 ? [v[i - at] as number] : [];
          });
          return new Set(given).size === 1 ? given[0] : NaN;
        });
        const grid = { ...g, current: true, ...(asOf !== undefined && { asOf }) } as const;
        expect([...(await slice(log, grid, [[0, 22]])).value.data]).toEqual(want);
      }
    }
  });

  it('takes the place of a text that is searched by meaning, and of an embedding', async () => {
    const embedder: Embedder = {
      model: 'length-1',
      size: 2,
      metric: 'l2',
      embed: async (texts) => texts.map((t) => [t.length, 1]),
    };
    const log = new Log({ engine: memoryEngine(), door });
    await log.append([
      rec('a', 1, { t: 'aaa' }),
      rec('b', 5, { t: 'bbbbb' }, ['a']),
      rec('c', 1, { t: 'c' }),
    ]);
    const textOf = (x: Rec): string => (x.body as { t: string }).t;
    const made = await embeddingsFor(log, { embedder, concept: 'c@1', textOf });
    await log.append(made.map((d, i) => ({ ...d, id: `e${i}`, author: 'ana' })));
    const q = { embedder, concept: 'c@1', like: 'xxx' };
    expect((await similar(log, { ...q, k: 1 })).value).toMatchObject([{ id: 'a', distance: 0 }]);
    const now = { ...q, current: true } as const;
    expect(ids((await similar(log, { ...now, k: 9 })).value)).toEqual(['b', 'c']);
    expect(ids((await similar(log, { ...now, asOf: 4, k: 9 })).value)).toEqual(['a', 'c']);
    const by = await alike(log, { ...now, distance: 9 });
    expect([by.standing, ids(by.value)]).toEqual(['as-held', ['b', 'c']]);
    expect((await alike(log, { ...q, distance: 9 })).standing).toBe('settled');
    // The embedding of `c` was wrong. The new one stands for it alone.
    const wrong = (await log.scan({ concepts: [EMBEDDING] })).find((x) =>
      x.refs.some((y) => y.target === 'c'),
    ) as Rec;
    const body = { ...(wrong.body as object), v: [7, 1] };
    const refs = [...wrong.refs, { role: 'supersedes', target: wrong.id }];
    await log.append([{ ...wrong, id: 'e9', body, refs }]);
    const found = (await similar(log, { ...now, k: 9 })).value.find((x) => x.id === 'c');
    expect(found?.distance).toBe(4);
  });

  it('still holds after it was redacted, in a sealed log', async () => {
    const log = await SealedLog.open({
      content: anything,
      engine: memoryEngine(),
      vault: memoryVault(),
      signer: signerOf(new Uint8Array(32).fill(7)),
      door,
    });
    const draft = (stamp: number, x: number, corrects: readonly string[] = []) => ({
      concept: 'c@1',
      stamp,
      entity: 'e',
      refs: corrects.map((target) => ({ role: 'supersedes', target })),
      body: { v: [x], x },
    });
    const [a] = (await log.append([draft(1, 1)])) as [string];
    const [b] = (await log.append([draft(2, 2, [a])])) as [string];
    const [c] = (await log.append([draft(1, 3)])) as [string];
    const q = { concept: 'c@1', path: 'v', to: [1], k: 9, current: true } as const;
    expect(ids((await nearest(log, q)).value)).toEqual([b, c].sort());
    await log.redact([b], { stamp: 3 });
    const left = await nearest(log, q);
    expect(ids(left.value)).toEqual([c]);
    expect(left.redacted).toEqual([b]);
    expect(ids((await nearest(log, { ...q, asOf: 1 })).value)).toEqual([a, c].sort());
    // Series read the same version.
    const last = { concept: 'c@1', path: 'x', current: true };
    expect((await latest(log, { ...last, asOf: 1 })).value).toHaveLength(1);
    expect((await latest(log, last)).value).toMatchObject([{ id: c }]);
  });
});

describe('what is kept of the corrections', () => {
  it('changes with each write, and answers as a new reader of the log does', async () => {
    for (let seed = 1; seed <= 25; seed++) {
      const r = mulberry32(seed);
      const engine = memoryEngine();
      const log = new Log({ engine, door });
      const all: Rec[] = [];
      for (let write = 0; write < 8; write++) {
        // Some of what is corrected comes later, and some never.
        const some = Array.from({ length: gen.int(1, 30)(r) }, (_, i) =>
          rec(
            `r${all.length + i}`,
            gen.int(0, 50)(r),
            { v: gen.int(0, 9)(r) },
            r() < 0.3 ? [`r${gen.int(0, 150)(r)}`] : [],
          ),
        ).map((x) => ({ ...x, refs: x.refs.filter((ref) => ref.target !== x.id) }));
        await log.append(some);
        all.push(...some);
        if (write === 5) await log.cut('c@1');
        for (const asOf of [undefined, gen.int(0, 50)(r), undefined]) {
          const q = {
            concept: 'c@1',
            path: 'v',
            every: 10,
            current: true,
            ...(asOf !== undefined && { asOf }),
          } as const;
          const mine = await windows(log, q);
          expect(mine.value).toEqual((await windows(new Log({ engine, door }), q)).value);
          const count = mine.value.reduce((n, w) => n + w.count, 0);
          expect(count).toBe(seen(all, asOf).length);
        }
      }
    }
  });
});

it('a cut names exactly the records that were read, whichever rows of a tile they are', async () => {
  const log = new Log({ engine: memoryEngine(), door });
  await log.append(Array.from({ length: 40 }, (_, i) => rec(`r${i}`, i, { v: i })));
  const [part] = await log.parts(['c@1']);
  const { tile } = part as NonNullable<typeof part>;
  const r = mulberry32(5);
  for (let i = 0; i < 300; i++) {
    const rows = Array.from({ length: 40 }, (_, at) => at).filter(
      () => r() < (i % 3) / 2 || r() < 0.9,
    );
    const of = rows.map((at) => tile.ids[at] as string).sort();
    const cut = { size: of.length, digest: sha256Hex(new TextEncoder().encode(of.join('\n'))) };
    // The first is worked out, and the second may be remembered.
    expect([cutOf([{ tile, rows }]), cutOf([{ tile, rows }])]).toEqual([cut, cut]);
  }
});
