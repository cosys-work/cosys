/**
 * What a device takes from others. It says what the device does not have: a record outside
 * its interest was never asked for, which is something else than a record that has not come.
 *
 * An interest is a set of names, so interests are ordered by containment like any other set.
 *
 * @module
 */

import { bytesToHex, sha256Bytes } from '@cosys/crypto';

import { orderOf, type Order } from './order.ts';
import type { Tile } from './tile.ts';

/**
 * A record is taken when any one of these names it: its concept, its entity, or an id that one of its refs
 * points at. So every name added takes more. That is unlike a scan, whose lists each narrow it.
 *
 * It tells whoever is asked what this device looks for.
 */
export interface Interest {
  readonly concepts?: readonly string[];
  readonly entities?: readonly string[];
  readonly targets?: readonly string[];
}

/** An interest, or `null` for everything there is. */
export type Takes = Interest | null;

const LISTS = ['concepts', 'entities', 'targets'] as const;
type List = (typeof LISTS)[number];

const namesIn = (x: Interest): Set<string> =>
  new Set(LISTS.flatMap((list) => (x[list] ?? []).map((name) => `${list} ${name}`)));

/** The interest with its names sorted and each there once, so that one interest has one text. */
export function interestOf(x: Interest): Interest {
  const out: Partial<Record<List, readonly string[]>> = {};
  for (const list of LISTS) {
    const names = [...new Set(x[list] ?? [])].sort();
    if (names.length > 0) out[list] = names;
  }
  return out;
}

/** The least interest that contains both. */
export const joined = (a: Takes, b: Takes): Takes =>
  a &&
  b &&
  interestOf(
    Object.fromEntries(LISTS.map((list) => [list, [...(a[list] ?? []), ...(b[list] ?? [])]])),
  );

/** How one interest stands to another: `contains` when it takes all that the other takes, and more. */
export function interestOrder(a: Takes, b: Takes): Order {
  if (a && b) return orderOf(namesIn(a), namesIn(b));
  if (a) return 'within';
  return b ? 'contains' : 'same';
}

/** Whether `a` takes all that `b` takes. */
export const covers = (a: Takes, b: Takes): boolean =>
  ['same', 'contains'].includes(interestOrder(a, b));

/**
 * What was asked of a source that the source itself does not take. `null` when there is nothing of the
 * kind, and `'the rest'` when everything was asked of one that takes only some.
 */
export type Lack = Interest | 'the rest' | null;

export function lackOf(asked: Takes, takes: Takes): Lack {
  if (covers(takes, asked)) return null;
  if (!asked || !takes) return 'the rest';
  return interestOf(
    Object.fromEntries(
      LISTS.map((list) => [list, (asked[list] ?? []).filter((x) => !takes[list]?.includes(x))]),
    ),
  );
}

/** Whether some record in the tile is one the interest takes. A tile comes whole, so the others come too. */
export function wantedBy(interest: Takes): (tile: Tile) => boolean {
  if (!interest) return () => true;
  const [concepts, entities, targets] = LISTS.map((list) => new Set(interest[list] ?? []));
  return (tile) =>
    concepts?.has(tile.concept) ||
    (!!entities?.size && tile.entities.some((e) => entities.has(e))) ||
    (!!targets?.size &&
      tile.ids.some((_, at) => tile.refs(at).some(({ target }) => targets.has(target))));
}

/** A short name for an interest, for a store's own notes. */
export const markOf = (interest: Interest): string =>
  bytesToHex(
    sha256Bytes(new TextEncoder().encode(JSON.stringify(interestOf(interest)))).subarray(0, 16),
  );
