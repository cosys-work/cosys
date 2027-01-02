/**
 * Writes `archetypes.json`: archetypes, the bodies of one entity's records in order, and what they come to. Both languages
 * are held to it. `no` tells that one does not fit, by the place of the body, and why.
 *
 *     npx tsx packages/penlog/vectors/make-archetypes.ts
 */

import { writeFileSync } from 'node:fs';

import { parseArchetype, product, versioned, type Archetype } from '@cosys/meta';

import { mergedBy, misfit } from '../src/kernel/archetypes.ts';

let seed = 11;
const upTo = (n: number): number => {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return (seed >>> 8) % n;
};
const oneOf = <T>(xs: readonly T[]): T => xs[upTo(xs.length)] as T;

const NUMBERS = [0, -0, 1, 2, -3, 0.1, 0.2, 0.3, 1e21, -1e21, 9007199254740991, 5e-324];
const ITEMS = ['a', 'b', 'é', 1, 1.5, true, null, { a: 1, b: 2 }, { b: 2, a: 1 }, [1], []];
const number = (): number => oneOf(NUMBERS);
const list = (): unknown[] => Array.from({ length: upTo(4) }, () => oneOf(ITEMS));
const fields = (one: () => unknown): unknown =>
  Object.fromEntries(
    ['x', 'y', 'z'].filter(() => upTo(3) > 0).map((n) => [n, upTo(6) ? one() : null]),
  );
/** A body for this archetype, and now and then one that does not fit it. */
const body = (a: Archetype): unknown => {
  if (upTo(40) === 0) return oneOf([null, 'text', true, 7, [1], { more: 1 }, { more: 'text' }]);
  switch (a._tag) {
    case 'versioned':
      return body(a.of);
    case 'monoidal':
      return number();
    case 'algebraic':
      return list();
    case 'least':
      return upTo(3) ? number() : fields(number);
    case 'any':
    case 'every':
      return upTo(3) ? upTo(2) === 0 : fields(() => upTo(2) === 0);
    case 'ranked':
      return { rank: oneOf([1, 2, -0, 0, 1.5]), what: oneOf(ITEMS) };
    case 'product':
      return Object.fromEntries(
        Object.entries(a.parts)
          .filter(() => upTo(4) > 0)
          .map(([name, part]) => [name, body(part)]),
      );
    default:
      return oneOf([number, list, () => fields(number)])();
  }
};

const plain = ['ephemeral', 'numerical', 'monoidal', 'categorical', 'algebraic'] as const;
const visit = product({
  count: 'monoidal',
  tags: 'algebraic',
  seen: 'ephemeral',
  marks: 'numerical',
});
/** Added after the rest, so that the cases before stay as they were. */
const joining: Archetype[] = [
  ...(['least', 'any', 'every', 'ranked'] as const).map(parseArchetype),
  product({ first: 'least', open: 'any', checked: 'every', says: 'ranked', count: 'monoidal' }),
  versioned('ranked'),
];
const all: Archetype[] = [
  ...plain.map(parseArchetype),
  visit,
  product({ at: visit, ways: 'categorical' }),
  versioned('categorical'),
  versioned(visit),
];
const said = (archetype: Archetype, bodies: readonly unknown[]) => {
  const no = bodies.flatMap((x, at) => {
    const why = misfit(archetype, x);
    return why === null ? [] : [{ at, why }];
  });
  if (no.length > 0) return { archetype, bodies, no };
  try {
    return { archetype, bodies, value: mergedBy(archetype, bodies) };
  } catch (e) {
    return { archetype, bodies, fails: (e as Error).message };
  }
};
const some = <T>(one: () => T): T[] => Array.from({ length: upTo(6) }, one);
const [adds, joins] = [parseArchetype('monoidal'), parseArchetype('algebraic')];
const cases = [
  ...all.flatMap((a) =>
    Array.from({ length: 24 }, () =>
      said(
        a,
        some(() => body(a)),
      ),
    ),
  ),
  ...[adds, joins].flatMap((a) =>
    Array.from({ length: 24 }, () =>
      said(
        a,
        some(() => fields(a === adds ? number : oneOf([number, list]))),
      ),
    ),
  ),
  ...Array.from({ length: 12 }, () => said(joins, [number(), ...some(number)])),
  said(adds, [1e308, 1e308]),
  said(joins, [-0, -0]),
  said(joins, [1, [1], { x: 1 }]),
  ...joining.flatMap((a) =>
    Array.from({ length: 24 }, () =>
      said(
        a,
        some(() => body(a)),
      ),
    ),
  ),
  said(parseArchetype('least'), [1, { x: 1 }]),
  said(parseArchetype('ranked'), [
    { rank: 1, what: '\u{1F600}' },
    { rank: 1, what: '\uFFFD' },
  ]),
];
// A number that JSON writes as another is read back as it would be.
const text = JSON.stringify(cases);
writeFileSync(
  new URL('archetypes.json', import.meta.url),
  `${text.replaceAll('},{"archetype"', '},\n{"archetype"')}\n`,
);
