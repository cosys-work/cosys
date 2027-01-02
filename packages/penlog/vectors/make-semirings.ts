/**
 * Writes `semirings.json`: links with what every place they lead to is worth, and provenance with what it reads as. Both
 * languages are held to it. An endless number is written as text, since JSON has none.
 *
 *     npx tsx packages/penlog/vectors/make-semirings.ts
 */

import { writeFileSync } from 'node:fs';

import { mulberry32, gen, type Rec } from '@cosys/meta';

import { memoryEngine, MIN_SUM, paths, REACHED, ROUTE, SHORTEST, TOTAL, WHY, WIDEST } from '../src/index.ts';
import { Log } from '../src/kernel/log.ts';
import {
  COUNTED,
  levels,
  readAs,
  SETS,
  trusting,
  type Derivation,
  type Derived,
  type Origin,
  type Reading,
} from '../src/user/provenance.ts';

const r = mulberry32(41);
const PLACES = ['a', 'b', 'c', 'd', 'é', '\u{1f600}', '\uffee'];
const WORTHS = {
  reached: REACHED,
  shortest: SHORTEST,
  widest: WIDEST,
  total: TOTAL,
  shown: ROUTE,
  sets: WHY,
};
const said = (x: unknown): unknown =>
  typeof x === 'number' && !Number.isFinite(x) ? String(x) : x;

async function walk() {
  const around = r() < 0.5;
  const links = Array.from({ length: gen.int(0, 9)(r) }, (_, i) => {
    const [a, b] = [gen.int(0, 6)(r), gen.int(0, 6)(r)];
    const ends = around ? [a, b] : [Math.min(a, b), Math.max(a, b) + (a === b ? 1 : 0)];
    const [from, to] = ends.map((at) => PLACES[at % 7] as string) as [string, string];
    return { record: `r${i}`, from, to, weight: gen.pick([0.1, 0.2, 0.7, 1, 3])(r) };
  }).filter((x) => around || x.from !== 'a' || x.to !== 'a');
  const log = new Log({ engine: memoryEngine(), door: () => null });
  const base = { concept: 'link@1', author: 'ana', stamp: 1, entity: '', refs: [] };
  if (links.length > 0)
    await log.append(links.map(({ record, ...body }): Rec => ({ ...base, id: record, body })));
  const most = r() < 0.3 ? gen.int(0, 3)(r) : undefined;
  const along = { concept: 'link@1', from: 'from', to: 'to', weight: 'weight' };
  const worths: Record<string, unknown> = {};
  for (const [name, worth] of Object.entries(WORTHS))
    try {
      const q = {
        from: 'a',
        along,
        worth: worth as typeof TOTAL,
        ...(most !== undefined && { most }),
      };
      const { value } = await paths(log, q);
      worths[name] = Object.fromEntries([...value].map(([place, x]) => [place, said(x)]));
    } catch (e) {
      worths[name] = { fails: (e as Error).message };
    }
  return { links, most: most ?? null, worths };
}

const AUTHORS = ['ana', 'bo', 'cy'] as const;
const records = ['r1', 'r2', 'r3', 'r4', 'r5'].map((id, i) => ({
  ...{ id, concept: 'x@1', stamp: i + 1 },
  author: AUTHORS[i % 3] as string,
}));
const sources = new Map<string, Origin>(records.map((x) => [x.id, x]));
function read() {
  const ways: Derivation[] = Array.from({ length: gen.int(0, 4)(r) }, () => ({
    records: Array.from({ length: gen.int(0, 3)(r) }, () =>
      gen.pick([...sources.keys()])(r),
    ).sort(),
    times: gen.int(1, 5)(r),
    adds: {},
  }));
  const from: Derived = {
    ...{ kind: 'response', standing: 'settled', redacted: [], moved: [], totals: [], sources },
    rows: [{ row: {}, ways }],
  };
  const as = <T>(reading: Reading<T>): unknown => said(readAs(from, reading)[0]?.worth);
  const level = as({ ring: levels(AUTHORS), of: (x) => x.author as 'ana' });
  return {
    ways: ways.map(({ records: ids, times }) => ({ records: ids, times })),
    counted: as(COUNTED),
    sets: as(SETS),
    trusted: as(trusting(['ana', 'cy'])),
    cost: as({ ring: MIN_SUM, of: (x) => x.stamp / 10 }),
    level: level === null ? null : AUTHORS.indexOf(level as 'ana'),
  };
}

const walks = [];
for (let i = 0; i < 80; i++) walks.push(await walk());
const reads = Array.from({ length: 80 }, read);
const lines = (all: readonly unknown[]): string => all.map((x) => JSON.stringify(x)).join(',\n');
writeFileSync(
  new URL('semirings.json', import.meta.url),
  `{"records":${JSON.stringify(records)},\n"walks":[\n${lines(walks)}\n],\n"reads":[\n${lines(reads)}\n]}\n`,
);
