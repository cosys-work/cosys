/**
 * What a backend owes, as seeded laws. A backend passes when `storeLaws` returns: its two verbs then
 * behave as a pen log's do, and every answer PrismQL gives over it is the one it gives in memory.
 *
 * @module
 */

import { gen, mulberry32, PenError, type Gen, type Rec } from '@cosys/meta';

import { inScan, memoryStore, type Scan, type Store } from './store.ts';

/** The seed of `storeLaws` and how many runs it makes. */
export interface StoreLawOptions {
  readonly seed?: number;
  readonly runs?: number;
}

const CONCEPTS = ['reading@1', 'note@1', "o'brien@1"] as const;
// Quotes, wildcards, an empty JSON-like text and letters beyond ASCII: what breaks careless SQL.
const TEXTS = ['', "'; drop table prism_records; --", '%_\\', '{"a":1}', 'नमस्ते', 'a\nb'] as const;
const IDS = ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', "r'7"] as const;

/** A record whose content follows from its id, so one id never names two records. */
function recordOf(id: string): Rec {
  const r = mulberry32([...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7));
  const pick = <T>(xs: readonly T[]): T => gen.pick(xs)(r);
  return {
    id,
    concept: pick(CONCEPTS),
    author: pick(['ana', 'bina']),
    // Past 32 bits, as a time in milliseconds is.
    stamp: 1_790_000_000_000 + gen.int(0, 3)(r),
    entity: pick(['patient:1', 'patient:2', 'पाटी:1']),
    refs: gen.array(
      (q) => ({ role: gen.pick(['patient', 'supersedes'])(q), target: gen.pick(IDS)(q) }),
      3,
    )(r),
    body: r() < 0.2 ? null : { text: pick(TEXTS), value: r() * 1e6 - 5e5, on: r() < 0.5 },
  };
}

const some =
  <T>(xs: readonly T[], max: number): Gen<T[]> =>
  (r) =>
    gen.array(gen.pick(xs), max)(r);

const scanGen: Gen<Scan> = (r) => ({
  ...(r() < 0.4 ? { concepts: some(CONCEPTS, 2)(r) } : {}),
  ...(r() < 0.4 ? { entities: some(['patient:1', 'patient:2', 'पाटी:1', '%'], 2)(r) } : {}),
  ...(r() < 0.3 ? { ids: some(IDS, 4)(r) } : {}),
  ...(r() < 0.3 ? { targets: some(IDS, 3)(r) } : {}),
});

const byId = (rs: readonly Rec[]): string =>
  JSON.stringify([...rs].sort((a, b) => (a.id < b.id ? -1 : 1)).map(fields));
const fields = (r: Rec): unknown => [
  r.id,
  r.concept,
  r.author,
  r.stamp,
  r.entity,
  r.refs.map((x) => [x.role, x.target]),
  r.body === null ? null : Object.entries(r.body as object).sort(([a], [b]) => (a < b ? -1 : 1)),
];

/** The same record with its keys in another order. */
const respelled = (r: Rec): Rec =>
  JSON.parse(JSON.stringify(r), (_k, v: unknown) =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).reverse())
      : v,
  ) as Rec;

/**
 * Runs the laws on fresh stores from `open`:
 *
 * 1. a scan gives exactly the records a scan of the same set in memory gives, each as appended;
 * 2. appending again, in any order, any batches and any key order, changes nothing;
 * 3. a scan only grows as records are appended;
 * 4. a different record under a held id is refused with a `PenError` and the held one stays;
 * 5. appends made at once all arrive.
 */
export async function storeLaws(
  open: () => Promise<Store>,
  options: StoreLawOptions = {},
): Promise<void> {
  const seed = options.seed ?? 1;
  const r = mulberry32(seed);
  for (let run = 0; run < (options.runs ?? 25); run++) {
    const fail = (law: string, detail: unknown): never => {
      throw new Error(
        `store law failed: ${law} (seed ${seed}, run ${run}): ${JSON.stringify(detail)}`,
      );
    };
    const store = await open();
    const model = memoryStore();
    const scans = Array.from({ length: 4 }, () => scanGen(r));
    let before = await Promise.all(scans.map((s) => store.scan(s)));

    for (let batch = 0; batch < 3; batch++) {
      const records = gen.deliveries(some(IDS, 5)(r))(r).map(recordOf);
      if (batch === 2) await Promise.all(records.map((x) => store.append([x])));
      else await store.append(records);
      await model.append(records);
      const after = await Promise.all(scans.map((s) => store.scan(s)));
      for (const [i, s] of scans.entries()) {
        const want = await model.scan(s);
        const got = after[i] as Rec[];
        if (byId(got) !== byId(want)) fail('a scan gives exactly what it names', { s, got, want });
        if (!got.every((x) => inScan(s, x))) fail('a scan gives only what it names', { s, got });
        const ids = new Set(got.map((x) => x.id));
        if (!(before[i] as Rec[]).every((x) => ids.has(x.id))) fail('a scan only grows', { s });
      }
      before = after;
    }

    const all = await store.scan({});
    await store.append([...all].reverse().map(respelled));
    if (byId(await store.scan({})) !== byId(all)) fail('appending again changes nothing', all);

    const held = all[0];
    if (!held) continue;
    const forged: Rec = { ...held, body: { text: 'forged' } };
    const refused = await store.append([forged]).then(
      () => false,
      (e: unknown) => e instanceof PenError,
    );
    if (!refused) fail('a different record under a held id is refused', forged);
    if (byId(await store.scan({ ids: [held.id] })) !== byId([held]))
      fail('the held one stays', held);
  }
}
