import { mulberry32 } from '@cosys/meta';
import { expect, it } from 'vitest';

import { canonicalJson } from '../src/json.ts';

/** The rule in one line: keys in order, in every object there is. Ids are hashes of this text. */
const bySpelling = (x: unknown): string =>
  JSON.stringify(x, (_k, v: unknown) =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );

it('writes what ordering the keys of every object gives, for anything it is given', () => {
  const r = mulberry32(9);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
  const plain = [
    ...[0, -0, 1.5, 1e21, Number.NaN, Infinity, 'नमस्ते', '\ud800', true, null, undefined],
    ...[new Date(0), new Map([[1, 2]]), new Uint8Array(3), () => 1, [], {}, [undefined], [, 1]],
    { toJSON: () => ({ b: 1, a: { d: 1, c: 2 } }) },
    [{ toJSON: () => undefined }],
  ];
  const value = (deep: number): unknown => {
    if (deep === 0 || r() < 0.3) return pick(plain);
    const inside = Array.from({ length: Math.floor(r() * 5) }, () => value(deep - 1));
    return r() < 0.5
      ? inside
      : Object.fromEntries(inside.map((x) => [pick(['b', 'a', '10', '9', '__proto__', 'é']), x]));
  };
  for (let run = 0; run < 3000; run++) {
    const x = value(4);
    expect(canonicalJson(x)).toBe(bySpelling(x));
  }
});
