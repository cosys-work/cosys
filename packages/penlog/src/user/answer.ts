/**
 * What a reader outside SQL gives back, and the filters its readers share. What only grows is
 * `settled`. What a later record could take back is `as-held`, and names the records it was read from.
 *
 * @module
 */

import type { HeldCut } from '@cosys/prismql';

import { cluesOf } from '../kernel/filter.ts';
import type { Lost, Part, Readable } from '../kernel/log.ts';
import type { Tile } from '../kernel/tile.ts';
import { proposed } from './lookup.ts';
import { matches, type Json } from './json.ts';
import { cutOf, lostIn, only } from './table.ts';

export interface Settled<T> extends Lost {
  readonly standing: 'settled';
  /** Only grows, but for what came from a record in `redacted` or `moved`. */
  readonly value: T;
}
export interface AsHeld<T> extends Lost {
  readonly standing: 'as-held';
  readonly value: T;
  readonly cut: HeldCut;
}
export const settled = <T>(value: T, parts: readonly Part[]): Settled<T> => ({
  standing: 'settled',
  value,
  ...lostIn(parts),
});
export const lostOf = async (log: Readable, concept: string): Promise<Lost> =>
  (await log.lostOf?.(concept)) ?? { redacted: [], moved: [] };
export const asHeld = <T>(value: T, parts: readonly Part[]): AsHeld<T> => ({
  standing: 'as-held',
  value,
  cut: cutOf(parts),
  ...lostIn(parts),
});

export function* rowsIn(parts: readonly Part[]): Generator<readonly [Tile, number]> {
  for (const { tile, rows } of parts) for (const at of rows) yield [tile, at];
}

/** Which records to read. None of it can turn a settled answer into one that is taken back. */
export interface Among {
  readonly entity?: string | readonly string[];
  /** Stamps from here up to and with `to`. */
  readonly from?: number;
  readonly to?: number;
  /** What the body holds, as in `containing`. */
  readonly where?: Json;
}

/** A concept's tiles, with only the rows that pass. */
export async function among(log: Readable, concept: string, f: Among): Promise<Part[]> {
  const { from = null, to = null } = f;
  const entities =
    f.entity === undefined ? null : new Set(typeof f.entity === 'string' ? [f.entity] : f.entity);
  const clues = f.where === undefined ? [] : cluesOf(f.where);
  const parts =
    (entities && (await log.partsAbout?.(concept, [...entities]))) ??
    (await log.parts(
      [concept],
      from === null && to === null ? {} : { '@stamp': [from, to] },
      clues,
    ));
  const test = f.where === undefined ? null : matches(f.where);
  if (from === null && to === null && !entities && !test) return parts;
  return parts.map((part) => {
    const { tile } = part;
    const inTime = (at: number): boolean => {
      const t = tile.stamps[at] as number;
      return (from === null || t >= from) && (to === null || t <= to);
    };
    // Whose record a redacted one was is not known any more, so all of them are named.
    return {
      ...only({ ...part, rows: [] }, inTime),
      rows: proposed(part, clues, entities).filter(
        (at) =>
          inTime(at) &&
          (!entities || entities.has(tile.entities[at] as string)) &&
          (!test || test(tile, at)),
      ),
    };
  });
}
