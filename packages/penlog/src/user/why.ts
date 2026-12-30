/**
 * Whom an answer rests on. The records behind a row are its provenance, and a reader accepts the row
 * when it follows from records they trust. For a question that only grows both come from
 * asking it again of fewer records, so no engine has to carry a mark along with each row.
 *
 * @module
 */

import type { Part, Readable } from '../kernel/log.ts';
import type { SqlRow } from './sql.ts';
import type { Way } from './plan.ts';
import { lostIn, only } from './table.ts';

/**
 * The log as someone sees who takes only what these authors wrote. Every read takes it in place of the
 * log, and trusting one more author only adds records. A version by anyone else replaces nothing here.
 *
 * It is as good as the authors are: a `SealedLog` checks signatures, and in a `Log` that is its door's work.
 */
export function writtenBy(log: Readable, authors: Iterable<string>): Readable {
  const taken = new Set(authors);
  const theirs = (parts: readonly Part[]): Part[] =>
    parts.map((p) => only(p, (at) => taken.has(p.tile.authors[at] as string)));
  const { partsAbout, lostOf, onLost } = log;
  return {
    parts: async (...asked) => theirs(await log.parts(...asked)),
    partsOf: async (ids) => theirs(await log.partsOf(ids)),
    scan: async (s) => (await log.scan(s)).filter((r) => taken.has(r.author)),
    ...(partsAbout && {
      partsAbout: async (...asked) => {
        const parts = await partsAbout.apply(log, asked);
        return parts && theirs(parts);
      },
    }),
    ...(lostOf && { lostOf: async (concept) => lostIn(theirs(await log.parts([concept]))) }),
    ...(onLost && { onLost: (forget) => onLost.call(log, forget) }),
  };
}

/** Whether one of `rows` is `row`, or what it became as its bounds moved. */
export const reached = (
  row: SqlRow,
  rows: readonly SqlRow[],
  ways: Readonly<Record<string, Way>>,
): boolean =>
  rows.some((now) =>
    Object.entries(row).every(([column, was]) => {
      const is = now[column] ?? null;
      if (is === was) return true;
      const way = ways[column];
      if (way !== 'up' && way !== 'down') return false;
      return was === null || (is !== null && (way === 'up' ? is > was : is < was));
    }),
  );

/**
 * A least set that is still enough: none of it can be left out. `enough` must hold of every larger set
 * once it holds of one. Takes about `k log n` calls to find `k` of `n` (Junker's QuickXplain). `null` when
 * all of them are not enough, or more than `most` are needed.
 */
export async function leastOf<T>(
  all: readonly T[],
  enough: (some: readonly T[]) => Promise<boolean>,
  most: number,
): Promise<T[] | null> {
  if (!(await enough(all))) return null;
  let found = 0;
  const among = async (sure: readonly T[], more: boolean, rest: readonly T[]): Promise<T[]> => {
    if (found > most || (more && (await enough(sure)))) return [];
    if (rest.length <= 1) {
      found += rest.length;
      return [...rest];
    }
    const half = rest.length >> 1;
    const [a, b] = [rest.slice(0, half), rest.slice(half)];
    const fromB = await among([...sure, ...a], true, b);
    const fromA = await among([...sure, ...fromB], fromB.length > 0, a);
    return [...fromA, ...fromB];
  };
  const least = await among([], true, all);
  return found > most ? null : least;
}
