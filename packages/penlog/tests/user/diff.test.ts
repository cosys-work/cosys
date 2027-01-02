import { gen, mulberry32, versioned, type Rec } from '@cosys/meta';
import { canonicalJson } from '@cosys/prismql';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { diffOf, isDiff, normalBody, withDiff } from '../../src/kernel/diff.ts';
import { diffRecords, withDiffs } from '../../src/user/diff-records.ts';
import { changedLeaves, frame, stacked } from '../../src/user/frames.ts';
import { records } from '../../src/user/records.ts';
import { contentBytes, readContent } from '../../src/kernel/content.ts';
import { memoryEngine } from '../../src/kernel/engine.ts';
import { changedKinds, describedKinds, kind, kindsOf } from '../../src/kernel/kinds.ts';
import { memoryRemote } from '../../src/kernel/remote.ts';
import { SealedLog, type SealedLogOptions } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';

type R = () => number;
/** The same numbers with others in some places. */
const having = (
  xs: readonly number[],
  ...all: readonly (readonly [number, number])[]
): number[] => {
  const out = [...xs];
  for (const [at, x] of all) out[at] = x;
  return out;
};
const TEXTS = [
  '',
  'a',
  'é😀',
  '__proto__',
  '10',
  '9',
  'a longer text, of more than sixteen 😀 letters',
];

function value(r: R, deep: number): unknown {
  const n = gen.int(0, deep > 0 ? 8 : 4)(r);
  if (n === 0) return null;
  if (n === 1) return gen.int(-3, 300)(r);
  if (n === 2) return gen.pick(TEXTS)(r);
  if (n === 3) return r() < 0.5;
  if (n === 4) return r() * 10 - 5;
  if (n === 5) return Array.from({ length: gen.int(0, 90)(r) }, () => gen.int(0, 9)(r));
  if (n === 6) return Array.from({ length: gen.int(0, 4)(r) }, () => value(r, deep - 1));
  return Object.fromEntries(
    Array.from({ length: gen.int(0, 4)(r) }, () => [gen.pick(TEXTS)(r), value(r, deep - 1)]),
  );
}

/** The same value with something changed in it, here and there. */
function touched(r: R, x: unknown): unknown {
  if (r() < 0.15) return value(r, 2);
  if (typeof x === 'string') {
    const all = [...x];
    all.splice(gen.int(0, all.length)(r), gen.int(0, 2)(r), ...gen.pick(['', '😁', 'bc'])(r));
    return all.join('');
  }
  if (Array.isArray(x)) {
    const out: unknown[] = [...(x as unknown[])];
    if (r() < 0.3) out.splice(gen.int(0, out.length)(r), gen.int(0, 3)(r), value(r, 1));
    else if (out.length > 0)
      for (let i = gen.int(1, 3)(r); i > 0; i--) {
        const at = gen.int(0, out.length - 1)(r);
        out[at] = typeof out[at] === 'number' ? r() * 100 : touched(r, out[at]);
      }
    return out;
  }
  if (typeof x !== 'object' || x === null) return value(r, 1);
  const entries = Object.entries(x).filter(() => r() > 0.1);
  if (r() < 0.3) entries.push([gen.pick(TEXTS)(r), value(r, 1)]);
  return Object.fromEntries(entries.map(([k, v]) => [k, r() < 0.4 ? touched(r, v) : v]));
}

describe('a diff', () => {
  it('gives the next body back, for any two', () => {
    const r = mulberry32(7);
    let small = 0;
    for (let run = 0; run < 4000; run++) {
      const old = normalBody(value(r, 3));
      const next = r() < 0.9 ? touched(r, old) : value(r, 3);
      const before = canonicalJson(old);
      const diff = diffOf(old, next);
      if (!diff) continue;
      small++;
      // As it comes out of a seal.
      const { body } = readContent(contentBytes('e', diff));
      expect(canonicalJson(withDiff(old, body)), `run ${run}`).toBe(canonicalJson(next));
      expect(canonicalJson(old)).toBe(before);
      // Keys are in the order that a tile gives them.
      expect(JSON.stringify(withDiff(old, body))).toBe(canonicalJson(next));
    }
    expect(small).toBeGreaterThan(1000);
  });

  it('holds only what changed, and shares the rest', () => {
    const cells = Array.from({ length: 1000 }, (_, i) => i);
    const text = 'x'.repeat(50);
    const old = { a: { b: [1, 2], cells }, c: { d: 1, e: 'kept as it was' }, text };
    const next = {
      a: { b: [1, 2], cells: having(cells, [130, 0], [700, 5]) },
      c: { e: 'kept as it was' },
      text: `${text}y`,
    };
    const diff = diffOf(old, next);
    expect(diff).toEqual({
      '@diff': {
        cut: [['c', 'd']],
        splice: [[['text'], 50, 0, 'y']],
        cells: [[['a', 'cells'], 1, [130, 700], [0, 5]]],
      },
    });
    const made = withDiff(old, diff) as typeof old;
    expect(made.a.b).toBe(old.a.b);
    // Neighbours go in larger leaves, or as one piece.
    const row = cells.map((x, i) => (i % 100 < 8 && i < 400 ? -1 : x));
    expect(diffOf(cells, row)?.['@diff'].cells?.[0]?.[1]).toBe(4);
    const run = cells.map((x, i) => (i >= 300 && i < 340 ? -1 : x));
    expect(diffOf(cells, run)?.['@diff'].splice?.[0]?.slice(1, 3)).toEqual([300, 40]);
    // Nothing changed, and all of it did.
    expect(diffOf(old, old)).toEqual({ '@diff': {} });
    expect(
      diffOf(
        cells,
        cells.map((x) => x + 0.5),
      ),
    ).toBeNull();
    expect(isDiff({ '@diff': {}, more: 1 })).toBe(false);
  });

  it('from anyone is refused when it is not one', () => {
    const old = { a: [1, 2, 3], t: 'a😀', o: { k: 1 } };
    const bad: unknown[] = [
      null,
      { put: [] },
      { '@diff': [] },
      { '@diff': { add: [] } },
      { '@diff': { put: [[[], 1]] } },
      { '@diff': { cut: [[]] } },
      { '@diff': { put: [[['o', 'k', 'x'], 1]] } },
      { '@diff': { put: [[['none', 'x'], 1]] } },
      { '@diff': { put: [[['a', 3], 1]] } },
      { '@diff': { put: [[['a', '0'], 1]] } },
      {
        '@diff': {
          put: [
            [['o'], 1],
            [['o', 'k'], 1],
          ],
        },
      },
      { '@diff': { put: [[['o'], 1]], cut: [['o']] } },
      { '@diff': { put: [[['t'], '\ud800']] } },
      { '@diff': { cut: [['none']] } },
      { '@diff': { cut: [['a', 0]] } },
      { '@diff': { splice: [[['a'], 2, 2, []]] } },
      { '@diff': { splice: [[['a'], 0, 1, 'x']] } },
      { '@diff': { splice: [[['a'], -1, 1, []]] } },
      // It would halve a character.
      { '@diff': { splice: [[['t'], 2, 0, 'x']] } },
      { '@diff': { cells: [[['a'], 0, [0], [1]]] } },
      { '@diff': { cells: [[['a'], 1, [3], [1]]] } },
      { '@diff': { cells: [[['a'], 1, [1, 0], [1, 1]]] } },
      { '@diff': { cells: [[['a'], 2, [0, 1], [1, 2]]] } },
      { '@diff': { cells: [[['a'], 2, [1], [1, 2]]] } },
      { '@diff': { cells: [[['a'], 1, [0], ['x']]] } },
      { '@diff': { cells: [[['a'], 1, [], [1]]] } },
    ];
    for (const diff of bad)
      expect(() => withDiff(old, diff), JSON.stringify(diff)).toThrow('not a diff');
    let deep: unknown = 1;
    for (let i = 0; i < 100; i++) deep = [deep];
    expect(() => withDiff(old, { '@diff': { put: [[['o', 'k'], deep]] } })).toThrow('not a diff');
    const proto = withDiff({ a: 1 }, { '@diff': { put: [[['__proto__'], { x: 1 }]] } });
    expect([Object.hasOwn(proto as object, '__proto__'), ({} as { x?: 1 }).x]).toEqual([
      true,
      undefined,
    ]);
  });

  it('reads as the shared vectors say', () => {
    const all = JSON.parse(
      readFileSync(new URL('../../vectors/diff.json', import.meta.url), 'utf8'),
    ) as { old: unknown; diff: unknown; next: unknown; refused?: true }[];
    expect(all.length).toBeGreaterThan(40);
    for (const { old, diff, next, refused } of all)
      if (refused) expect(() => withDiff(old, diff)).toThrow('not a diff');
      else expect(withDiff(old, diff)).toEqual(next);
  });
});

const body = z.strictObject({ name: z.string(), cells: z.array(z.number()).max(4096) });
const Whole = kind('scan@1', { body, samples: [{ name: 'a', cells: [] }, {}] });
const Scan = withDiffs(Whole);
const signer = (n: number) => signerOf(new Uint8Array(32).fill(n));
const opened = (n = 1, more: Partial<SealedLogOptions> = {}) =>
  SealedLog.open({
    ...kindsOf([Scan]),
    engine: memoryEngine(),
    vault: memoryVault(),
    signer: signer(n),
    door: () => null,
    ...more,
  });
const base = Array.from({ length: 1000 }, (_, i) => (i * 7) % 251);
const scan = (cells: number[], stamp: number, entity = 'a') => ({
  entity,
  stamp,
  body: { name: 'one', cells },
});
const rawOf = async (log: SealedLog, id: string): Promise<Rec> => {
  const [p] = await log.written.partsOf([id]);
  return p!.tile.record(p!.rows[0]!);
};

describe('records that hold what changed', () => {
  it('are written small and read whole', async () => {
    const log = await opened();
    const scans = diffRecords(log, Scan);
    const lists = [base];
    const ids = [await scans.add(scan(base, 1))];
    for (let i = 1; i < 6; i++) {
      lists.push(having(lists[i - 1] as number[], [i * 90, 255 - i]));
      ids.push(await scans.replace(scan(lists[i] as number[], i + 1)));
    }
    expect(isDiff((await rawOf(log, ids[5]!)).body)).toBe(true);
    const latest = await scans.latest('a');
    expect([latest.value?.id, latest.value?.body.cells, latest.without]).toEqual([
      ids[5],
      lists[5],
      [],
    ]);
    const all = await diffRecords(log, Scan).history('a');
    expect(all.value.map((x) => x.body.cells)).toEqual(lists);
    expect(Object.isFrozen(all.value[0]?.body.cells)).toBe(true);
    // A body that fits in little is written whole.
    const note = await scans.add(scan([1], 1, 'b'));
    const next = await scans.replace(scan([2], 2, 'b'));
    expect([
      isDiff((await rawOf(log, next)).body),
      (await scans.history('b')).value.map((x) => x.id),
    ]).toEqual([...[false, [note, next]]]);
    await expect(scans.replace(scan(['x'] as never, 9))).rejects.toThrow('cells');
    await expect(scans.add({ entity: 'a', body: { '@diff': {} } as never })).rejects.toThrow(
      'whole body',
    );
    expect(() => records(log, Scan)).toThrow('diffRecords');
    expect(() => diffRecords(log, Whole)).toThrow('withDiffs');
    expect(changedKinds([Scan], describedKinds([Whole]))[0]).toContain('begin scan@2');
    const sum = { body: z.number(), samples: [1], archetype: 'monoidal' } as const;
    expect(() => withDiffs(kind('sum@1', sum))).toThrow('no versions');
    const text = { body, samples: [{}], archetype: versioned('categorical') } as const;
    expect(withDiffs(kind('text@1', text)).archetype?._tag).toBe('versioned');
  });

  it('never read more than twice what they give', async () => {
    const log = await opened();
    const scans = diffRecords(log, Scan, { longest: 5 });
    await scans.add(scan(base, 0));
    let cells = base;
    for (let i = 1; i <= 20; i++) await scans.replace(scan((cells = having(cells, [i, 0])), i));
    const raw = (await log.written.scan({ concepts: ['scan@1'] })).sort(
      (a, b) => a.stamp - b.stamp,
    );
    const whole = raw.flatMap((x, i) => (isDiff(x.body) ? [] : [i]));
    expect(whole).toEqual([0, 6, 12, 18]);
    // By size, before the count is reached.
    const wide = diffRecords(log, Scan);
    await wide.add(scan(base, 0, 'w'));
    for (let i = 1; i <= 8; i++)
      await wide.replace(
        scan(
          (cells = cells.map((x, at) => (at >= i * 100 && at < i * 100 + 90 ? x + 1 : x))),
          i,
          'w',
        ),
      );
    const w = await log.written.scan({ concepts: ['scan@1'], entities: ['w'] });
    expect(w.filter((x) => !isDiff(x.body)).length).toBeGreaterThan(1);
    expect((await wide.latest('w')).value?.body.cells).toEqual(cells);
  });

  it('written apart both stand, and one that chooses takes the place of both', async () => {
    const [here, there, sent] = [await opened(1), await opened(2), memoryRemote()];
    const [mine, theirs] = [diffRecords(here, Scan), diffRecords(there, Scan)];
    const first = await mine.add(scan(base, 1));
    await here.push(sent);
    await there.pull(sent);
    await there.accept(await here.keys([first]));
    const a = await mine.replace(scan(having(base, [1, 0]), 2));
    const b = await theirs.replace(scan(having(base, [2, 0]), 3));
    await there.push(sent);
    await here.pull(sent);
    await here.accept(await there.keys([b]));
    const both = await mine.latest('a');
    expect([both.value?.id, both.others.map((x) => x.id)]).toEqual([b, [a]]);
    expect(both.value?.body.cells).toEqual(having(base, [2, 0]));
    await mine.replace(scan(having(base, [1, 0], [2, 0]), 4));
    const now = await mine.latest('a');
    expect([now.others, now.value?.body.cells]).toEqual([[], having(base, [1, 0], [2, 0])]);

    // A device that has the key of a diff, and not of what it was made of, says so.
    const late = await opened(3);
    await late.pull(sent);
    await late.accept(await there.keys([b]));
    const lacks = diffRecords(late, Scan);
    expect(await lacks.latest('a')).toMatchObject({
      value: null,
      without: [{ id: b, why: `${first} cannot be read` }],
    });
    await late.accept(await here.keys([first]));
    expect((await lacks.latest('a')).value?.body.cells).toEqual(having(base, [2, 0]));
  });

  it('can all be read when what they were made of is redacted', async () => {
    const log = await opened();
    const scans = diffRecords(log, Scan);
    const first = await scans.add(scan(base, 1));
    const second = await scans.replace(scan(having(base, [1, 0]), 2));
    const third = await scans.replace(scan(having(base, [2, 0]), 3));
    const { kept, moved } = await log.redact([first], { stamp: 4 });
    expect([kept.length, moved]).toEqual([1, [first]]);
    const all = await scans.history('a');
    expect([all.value.map((x) => x.id), all.without]).toEqual([[second, third], []]);
    expect(all.value.map((x) => x.body.cells)).toEqual([
      having(base, [1, 0]),
      having(base, [2, 0]),
    ]);
    expect((await scans.latest('a')).value?.id).toBe(third);
    const { value: f } = await scans.frames('a', 'cells');
    expect([...frame(f, 1)]).toEqual(having(base, [2, 0]));
    // What the second read as goes with it, and the third is then kept.
    const again = await log.redact([second], { stamp: 5 });
    expect([again.kept.length, [...again.moved].sort()]).toEqual([1, [second, ...kept].sort()]);
    expect((await scans.latest('a')).value?.body.cells).toEqual(having(base, [2, 0]));
    // One that nothing was made of leaves nothing.
    expect((await log.redact([third], { stamp: 6 })).kept).toEqual([]);
    expect(await scans.latest('a')).toMatchObject({ value: null, without: [] });
    const fresh = await scans.replace(scan(base, 8));
    expect((await scans.latest('a')).value?.id).toBe(fresh);
  });

  it('that are not what they say are named and not shown', async () => {
    const log = await opened();
    const scans = diffRecords(log, Scan);
    const first = await scans.add(scan(base, 1));
    const other = await scans.add(scan(base, 1, 'b'));
    const draft = (diff: object, target: string | null, stamp: number) => ({
      ...{ concept: 'scan@1', entity: 'a', stamp, body: { '@diff': diff } as Rec['body'] },
      refs: target === null ? [] : [{ role: 'supersedes', target }],
    });
    const bad = await log.append([
      draft({ put: [[['name'], 1]] }, first, 2),
      draft({ cells: [[['cells'], 1, [5000], [1]]] }, first, 3),
      draft({}, other, 4),
      draft({}, null, 5),
    ]);
    const all = await scans.history('a');
    expect(all.value.map((x) => x.id)).toEqual([first]);
    expect(all.without.map((x) => x.id)).toEqual(bad);
    expect(all.without.map((x) => x.why.replace(other, 'b'))).toEqual([
      expect.stringContaining('name'),
      expect.stringContaining('outside their list'),
      'b is not a version of the same thing',
      'it names no version it was made of',
    ]);
    expect((await scans.frames('a', 'cells')).without.map((x) => x.id)).toEqual(bad.slice(1));
    await expect(log.append([draft({ put: [[[], 1]] }, first, 6)])).rejects.toThrow('not a diff');
  });
});

describe('the frames of a list of numbers', () => {
  it('give every version as it is, with each leaf once', async () => {
    const log = await opened();
    const scans = diffRecords(log, Scan, { longest: 4 });
    const r = mulberry32(3);
    let cells = base;
    const lists = [cells];
    await scans.add(scan(cells, 0));
    for (let i = 1; i < 30; i++) {
      const kindOfChange = i % 4;
      if (kindOfChange === 1) cells = having(cells, [gen.int(0, 999)(r), 7.5]);
      if (kindOfChange === 2) cells = cells.map((x, at) => (at > 400 && at < 430 ? i : x));
      if (kindOfChange === 3) cells = cells.map((x, at) => (at % 200 === 0 ? -i : x));
      // And once in four only the name changes.
      lists.push(cells);
      const d = scan(cells, i);
      await scans.replace({ ...d, body: { ...d.body, name: `v${i}` } });
    }
    for (const leaf of [1, 7, 64, 5000]) {
      const { value: f, without } = await scans.frames('a', 'cells', leaf);
      expect([without, f.length, f.ids.length]).toEqual([[], 1000, 30]);
      lists.forEach((list, v) => expect([...frame(f, v)]).toEqual(list));
      expect([...stacked(f).data]).toEqual(lists.flat());
      for (let v = 1; v < 30; v++) {
        const differ = new Set(
          lists[v]!.flatMap((x, i) => (x === lists[v - 1]![i] ? [] : [Math.floor(i / leaf)])),
        );
        expect(changedLeaves(f, v - 1, v)).toEqual([...differ]);
      }
    }
    const { value: f } = await scans.frames('a', 'cells');
    expect(f.pool.length).toBeLessThan((30 * 1000) / 3);
    expect(() => frame(f, 30)).toThrow('no version');
    expect((await scans.frames('none', 'cells')).value.ids).toEqual([]);
    expect((await scans.frames('a', 'name')).without).toHaveLength(30);
    await scans.replace(scan([1], 40));
    await expect(scans.frames('a', 'cells')).rejects.toThrow('no one array');
  });
});
