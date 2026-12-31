/**
 * A question that is followed: each time, only what came since. An answer that only grows needs nothing
 * taken back, so a reader adds the new rows to those it has. Where every row comes from one row of each table,
 * those are the plan's answer over the new records of one table and what is held of the others, for each table in
 * turn. It is the plan itself that runs, over fewer rows.
 *
 * @module
 */

import type { Lost, Part, Readable } from '../kernel/log.ts';
import type { Settled } from './answer.ts';
import type { Join, Verdict } from './plan.ts';
import type { SqlRow } from './sql.ts';
import { only, type Cell } from './table.ts';

type Held = ReadonlyMap<string, readonly Part[]>;

/** What came since the last time. */
export interface Came extends Lost {
  /**
   * `true` the first time, when content was taken away, and where the change cannot be told from the rest:
   * drop the rows of before, and take these as all there are.
   */
  readonly anew: boolean;
  /** The new rows. One with a bound that moved takes the place of the row with the same `keys`. */
  readonly rows: readonly SqlRow[];
  /** For totals, the columns that tell one row from another; none when there is only one row. */
  readonly keys: readonly string[] | null;
}

/** @internal */
export interface Follows {
  readonly verdict: Extract<Verdict, { standing: 'free' }>;
  /** Changes when content that was read is no longer to be kept. */
  epoch(): number;
  held(): Promise<Held>;
  lost(held: Held): Lost;
  run(parts: Held): Promise<readonly SqlRow[]>;
}

interface Seen {
  readonly epoch: number;
  /** For each table, the records whose rows were given, and the tiles that held no others. */
  readonly ids: ReadonlyMap<string, Set<string>>;
  readonly tiles: ReadonlyMap<string, ReadonlySet<string>>;
  /** Totals, or all rows where they have to be compared. */
  readonly rows: readonly SqlRow[];
}

/** A question that is asked again and again, and gives only what came since. `Sql.follow` makes one. */
export class Following {
  private seen: Seen | null = null;
  private last: Promise<unknown> = Promise.resolve();

  /** @internal */
  constructor(private readonly o: Follows) {}

  /** The rows that came or moved since the last call, and all of them the first time. */
  next(): Promise<Came> {
    const mine = this.last.then(() => this.step());
    this.last = mine.catch(() => undefined);
    return mine;
  }

  private async step(): Promise<Came> {
    const { o } = this;
    for (;;) {
      const epoch = o.epoch();
      const seen = this.seen?.epoch === epoch ? this.seen : null;
      // Rows of before a redaction are not kept a moment longer.
      if (!seen) this.seen = null;
      const held = await o.held();
      const fresh = new Map([...held].map(([name, parts]) => [name, unseen(name, parts, seen)]));
      const { rows, all, anew } = await this.answer(held, fresh, seen);
      if (epoch !== o.epoch()) continue;
      const ids = new Map([...held.keys()].map((n) => [n, seen?.ids.get(n) ?? new Set<string>()]));
      for (const [name, parts] of fresh)
        for (const { tile, rows: at } of parts)
          for (const i of at) ids.get(name)?.add(tile.ids[i] as string);
      const tiles = new Map(
        [...held].map(([name, parts]) => [
          name,
          new Set(parts.filter((p) => p.rows.length === p.tile.count).map((p) => p.tile.id)),
        ]),
      );
      this.seen = { epoch, ids, tiles, rows: all };
      return { anew, rows, keys: this.keys(), ...o.lost(held) };
    }
  }

  private keys(): string[] | null {
    const { totals, columns } = this.o.verdict;
    return totals && columns.filter((_, i) => totals[i] === 'key').map((c) => c.name);
  }

  private async answer(
    held: Held,
    fresh: Held,
    seen: Seen | null,
  ): Promise<{ rows: readonly SqlRow[]; all: readonly SqlRow[]; anew: boolean }> {
    const { verdict, run } = this.o;
    const { linear, totals, columns } = verdict;
    const names = [...held.keys()].filter((n) => (fresh.get(n) as readonly Part[]).length > 0);
    if (seen && names.length === 0) return { rows: [], all: seen.rows, anew: false };
    if (seen && (linear || totals)) {
      const shares: (readonly SqlRow[])[] = [];
      for (const [i, name] of names.entries()) {
        // A pair of two new records is given once: with the first table's new ones, and not again.
        const parts = new Map(held);
        parts.set(name, fresh.get(name) as readonly Part[]);
        for (const later of names.slice(i + 1))
          parts.set(later, without(held.get(later) ?? [], fresh.get(later) ?? []));
        shares.push(await run(parts));
      }
      if (!totals) return { rows: shares.flat(), all: [], anew: false };
      const all = joined(
        [seen.rows, ...shares],
        columns.map((c, i) => [c.name, totals[i] as Join]),
      );
      if (all) return { rows: added(seen.rows, all), all, anew: false };
    }
    const all = await run(held);
    const fixed = columns.every((c) => c.way === 'fixed');
    if (seen && (fixed || totals)) return { rows: added(seen.rows, all), all, anew: false };
    return { rows: all, all: linear || !(fixed || totals) ? [] : all, anew: true };
  }
}

/** What came since the last time, by a reader outside SQL. */
export type Newly<T> = Settled<T> & {
  /** `true` the first time and when content was taken away: drop what came before, and take this as all there is. */
  readonly anew: boolean;
};

/**
 * Follows a settled reader of one concept, such as a series that is being recorded: it is given a log that
 * holds only the records it was not given before. `streamed(log, (fresh) => points(fresh, q))` gives the new
 * points each time.
 */
export function streamed<T>(
  log: Readable,
  read: (fresh: Readable) => Promise<Settled<T>>,
): { next(): Promise<Newly<T>> } {
  let ids = new Set<string>();
  let epoch = 0;
  let begun = -1;
  let last: Promise<unknown> = Promise.resolve();
  log.onLost?.(() => void epoch++);
  const step = async (): Promise<Newly<T>> => {
    for (;;) {
      const now = epoch;
      const anew = begun !== now;
      const before = anew ? new Set<string>() : ids;
      const given = new Set<string>();
      const fresh = (parts: readonly Part[]): Part[] =>
        parts
          .map((p) => only(p, (at) => !before.has(p.tile.ids[at] as string)))
          .filter((p) => {
            for (const at of p.rows) given.add(p.tile.ids[at] as string);
            return p.rows.length > 0 || p.closed !== undefined;
          });
      const found = await read({
        parts: async (...asked) => fresh(await log.parts(...asked)),
        partsOf: async (asked) => fresh(await log.partsOf(asked)),
        scan: async (s) => (await log.scan(s)).filter((r) => !before.has(r.id)),
      });
      if (epoch !== now) continue;
      for (const id of given) before.add(id);
      [ids, begun] = [before, now];
      return { ...found, anew };
    }
  };
  return {
    next: () => {
      const mine = last.then(step);
      last = mine.catch(() => undefined);
      return mine;
    },
  };
}

function unseen(name: string, parts: readonly Part[], seen: Seen | null): readonly Part[] {
  const [ids, tiles] = [seen?.ids.get(name), seen?.tiles.get(name)];
  if (!ids) return parts.filter((p) => p.rows.length > 0);
  return parts
    .filter((p) => !tiles?.has(p.tile.id))
    .map((p) => only(p, (at) => !ids.has(p.tile.ids[at] as string)))
    .filter((p) => p.rows.length > 0);
}

function without(parts: readonly Part[], those: readonly Part[]): Part[] {
  const byTile = new Map(those.map((p) => [p.tile, new Set(p.rows)]));
  return parts.map((p) => {
    const not = byTile.get(p.tile);
    return not ? only(p, (at) => !not.has(at)) : p;
  });
}

/** The rows of `all` that are not among those of before, each counted as often as it is there. */
function added(before: readonly SqlRow[], all: readonly SqlRow[]): SqlRow[] {
  const name = (row: SqlRow): string =>
    JSON.stringify(Object.entries(row).sort(([a], [b]) => (a < b ? -1 : 1)));
  const left = new Map<string, number>();
  for (const row of before) left.set(name(row), (left.get(name(row)) ?? 0) + 1);
  return all.filter((row) => {
    const n = left.get(name(row)) ?? 0;
    if (n > 0) left.set(name(row), n - 1);
    return n === 0;
  });
}

/** Totals of some of the rows each, as one, or `null` where they have to be worked out from the rows. */
export function joined(
  shares: readonly (readonly SqlRow[])[],
  columns: readonly (readonly [string, Join])[],
): SqlRow[] | null {
  const groups = new Map<string, Record<string, Cell>>();
  const keys = columns.filter(([, j]) => j === 'key').map(([n]) => n);
  for (const row of shares.flat()) {
    if (!columns.every(([n]) => Object.hasOwn(row, n))) return null;
    const key = JSON.stringify(keys.map((n) => row[n]));
    const whole = groups.get(key);
    if (!whole) groups.set(key, { ...row });
    for (const [n, j] of columns) {
      if (j === 'key') continue;
      const b = row[n] as Cell;
      // The engine sorts text by its bytes, and this language does not.
      if (b !== null && typeof b !== 'number') return null;
      if (!whole || b === null) continue;
      const a = whole[n] as number | null;
      whole[n] =
        a === null ? b : j === 'sum' ? a + b : j === 'max' ? Math.max(a, b) : Math.min(a, b);
    }
  }
  return [...groups.values()];
}
