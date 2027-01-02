/**
 * Writes `diff.json`: bodies, what changed, and the bodies that come of it, which every implementation has to give alike.
 *
 *     npx tsx packages/penlog/vectors/make-diff.ts
 */

import { writeFileSync } from 'node:fs';

import { diffOf, withDiff } from '../src/kernel/diff.ts';

const cells = Array.from({ length: 300 }, (_, i) => (i * 7) % 251);
const real = cells.map((x) => x / 8);
const words = 'Seen today 😀 and it was the same as at the last visit. ';
const pairs: [unknown, unknown][] = [
  [{ a: 1 }, { a: 1 }],
  [
    { a: 1, long: words },
    { a: 2, long: words },
  ],
  [
    { a: 1, b: { c: [1, 2], d: null }, long: words },
    { b: { c: [1, 2], d: 1.5 }, long: words },
  ],
  [
    { 10: 1, 9: 1, b: 1, long: words },
    { 10: 1, 9: 1, 2: 1, a: 1, b: 1, long: words },
  ],
  [
    { ﬁ: 1, long: words },
    { ﬁ: 1, '😀': 2, long: words },
  ],
  [
    { long: words, 'a.b': { '': 1 } },
    { long: words, 'a.b': { '': { __proto: 1 } } },
  ],
  [{ text: words }, { text: words.replace('😀', '😁') }],
  [{ text: words }, { text: words + 'More.' }],
  [{ text: words + words }, { text: words }],
  [words, `${words}é`],
  [
    [words, 1, 2],
    [words, 1],
  ],
  [
    [words, { a: 1 }, 3],
    [words, { a: 2 }, 3],
  ],
  [
    [{ n: 1 }, { n: 2 }, { n: 3 }, words],
    [{ n: 1 }, { n: 9 }, { n: 8 }, { n: 3 }, words],
  ],
  [{ cells }, { cells: cells.with(299, -1) }],
  [{ cells }, { cells: cells.map((x, i) => (i % 60 === 0 ? 1000 : x)) }],
  [{ cells }, { cells: cells.map((x, i) => (i > 250 ? 0.5 : x)) }],
  [{ cells }, { cells: cells.map((x, i) => (i % 70 < 5 ? 70_000 : x)) }],
  [{ cells }, { cells: [...cells, 1, 2, 3] }],
  [{ cells }, { cells: cells.slice(20) }],
  [{ real }, { real: real.with(3, 0.1).with(200, 1e300) }],
  [
    { real, x: { y: real } },
    { real: real.with(0, 0), x: { y: real.with(299, 4) } },
  ],
];
const made = pairs.map(([old, next]) => {
  const diff = diffOf(old, next);
  if (!diff) throw new Error(`no diff of ${JSON.stringify(old).slice(0, 60)}`);
  return { old, diff, next: withDiff(old, diff) };
});
const old = { a: [1, 2, 3], t: 'a😀', o: { k: 1 } };
// What a writer of ours would not write, and a reader takes.
const taken = [
  { cells: [[['a'], 2, [0, 1], [7, 8, 9]]] },
  { cells: [[['a'], 5, [0], [7, 8, 9]]] },
  { cells: [[['a'], 1, [], []]] },
  { put: [], cut: [] },
  { splice: [[['t'], 1, 2, '']] },
  { splice: [[['a'], 3, 0, [null, {}]]] },
].map((parts) => ({ old, diff: { '@diff': parts }, next: withDiff(old, { '@diff': parts }) }));
const refused = [
  [],
  { add: [] },
  { put: 1 },
  { put: [[['a']]] },
  { put: [[[], 1]] },
  { cut: [[]] },
  { put: [[['o', 'k', 'x'], 1]] },
  { put: [[['none', 'x'], 1]] },
  { put: [[['a', 3], 1]] },
  { put: [[['a', '0'], 1]] },
  { put: [[['o', 0], 1]] },
  { put: [[['a', 1.5], 1]] },
  {
    put: [
      [['o'], 1],
      [['o', 'k'], 1],
    ],
  },
  { put: [[['o'], 1]], cut: [['o']] },
  { cut: [['none']] },
  { cut: [['a', 0]] },
  { splice: [[['a'], 2, 2, []]] },
  { splice: [[['a'], 0, 1, 'x']] },
  { splice: [[['a'], -1, 1, []]] },
  { splice: [[['t'], 2, 0, 'x']] },
  { splice: [[['o'], 0, 0, []]] },
  { cells: [[['a'], 0, [0], [1]]] },
  { cells: [[['a'], 1, [3], [1]]] },
  { cells: [[['a'], 1, [1, 0], [1, 1]]] },
  { cells: [[['a'], 2, [0, 1], [1, 2]]] },
  { cells: [[['a'], 2, [1], [1, 2]]] },
  { cells: [[['a'], 1, [0], ['x']]] },
  { cells: [[['a'], 1, [], [1]]] },
  { cells: [[['t'], 1, [0], [1]]] },
].map((parts) => ({ old, diff: { '@diff': parts }, next: null, refused: true }));
const lines = [...made, ...taken, ...refused].map((x) => JSON.stringify(x));
writeFileSync(new URL('diff.json', import.meta.url), `[\n${lines.join(',\n')}\n]\n`);
