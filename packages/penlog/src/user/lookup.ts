/**
 * Which rows of a tile hold a value at a path: a list for each value, so that a search looks only at rows
 * that can match. A list belongs to one tile, is made when a path is first asked for, and goes with the
 * tile when a record in it is redacted. It only proposes rows, and the caller still tests each one.
 *
 * @module
 */

import type { Clue } from '../kernel/filter.ts';
import type { Part } from '../kernel/log.ts';
import type { Tile } from '../kernel/tile.ts';

/** Most values are in one row, so one row is kept without a list around it. */
type Rows = Map<unknown, number | number[]>;
interface Lists {
  readonly whole: Rows;
  readonly items: Rows;
}

const kept = new WeakMap<Tile, Map<string, Lists | null>>();

const put = (rows: Rows, value: unknown, at: number): void => {
  const have = rows.get(value);
  if (have === undefined) rows.set(value, at);
  else if (typeof have === 'number') {
    // One list can hold a value twice.
    if (have !== at) rows.set(value, [have, at]);
  } else if (have[have.length - 1] !== at) have.push(at);
};

function listsOf(tile: Tile, path: string): Lists | null {
  let byPath = kept.get(tile);
  if (!byPath) kept.set(tile, (byPath = new Map()));
  let found = byPath.get(path);
  if (found !== undefined) return found;
  // Each number of a packed vector would be an item.
  if (tile.blockOf(path)) found = null;
  else {
    found = { whole: new Map(), items: new Map() };
    for (let at = 0; at < tile.count; at++) {
      const v = tile.value(path, at);
      if (Array.isArray(v)) {
        for (const x of v) if (typeof x !== 'object' || x === null) put(found.items, x, at);
      } else if (v !== undefined && (typeof v !== 'object' || v === null)) put(found.whole, v, at);
    }
  }
  byPath.set(path, found);
  return found;
}

const NONE: readonly number[] = [];
const listOf = (rows: Rows, value: unknown): readonly number[] => {
  const have = rows.get(value);
  return have === undefined ? NONE : typeof have === 'number' ? [have] : have;
};

/** Whether rows in rising order have this one. */
function has(rows: readonly number[], at: number): boolean {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((rows[middle] as number) < at) low = middle + 1;
    else high = middle;
  }
  return rows[low] === at;
}

/**
 * The rows of a part, as `log.parts` gives it, that can match: those of the shortest list among the
 * clues and the entities. Every row when there is nothing to go by.
 */
export function proposed(
  { tile, rows }: Part,
  clues: readonly Clue[],
  entities: ReadonlySet<string> | null,
): readonly number[] {
  let best: readonly number[] | null = null;
  if (entities) {
    const { whole } = listsOf(tile, '@entity') as Lists;
    best = [...entities].flatMap((e) => listOf(whole, e));
    if (entities.size > 1) best = [...best].sort((a, b) => a - b);
  }
  for (const { path, value, item } of clues) {
    const lists = listsOf(tile, path);
    if (!lists) continue;
    const list = listOf(item ? lists.items : lists.whole, value);
    if (!best || list.length < best.length) best = list;
  }
  if (!best) return rows;
  return rows.length === tile.count ? best : best.filter((at) => has(rows, at));
}
