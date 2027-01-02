/**
 * What a reader outside SQL gives back, and the filters its readers share. What only grows is
 * `settled`. What a later record could take back is `as-held`, and names the records it was read from.
 *
 * @module
 */

import type { HeldCut } from '@cosys/prismql';

import { cluesOf } from '../kernel/filter.ts';
import { closedRows, SUPERSEDES, type Lost, type Part, type Readable } from '../kernel/log.ts';
import type { Tile } from '../kernel/tile.ts';
import { proposed } from '../kernel/lookup.ts';
import { matches, type Json } from './json.ts';
import { cutOf, lostIn, only, type RowsOf } from './table.ts';

export { SUPERSEDES };

/** An answer that no later record takes back. More may be added to it. */
export interface Settled<T> extends Lost {
  readonly standing: 'settled';
  /** Only grows, but for what came from a record in `redacted` or `moved`. */
  readonly value: T;
}
/** An answer from the records held here, which a later one may change. `cut` names what it was read from. */
export interface AsHeld<T> extends Lost {
  readonly standing: 'as-held';
  readonly value: T;
  readonly cut: HeldCut;
}
export const settled = <T>(value: T, parts: readonly RowsOf[]): Settled<T> => ({
  standing: 'settled',
  value,
  ...lostIn(parts),
});
export const lostOf = async (log: Readable, concept: string): Promise<Lost> =>
  (await log.lostOf?.(concept)) ?? { redacted: [], moved: [] };
export const asHeld = <T>(value: T, parts: readonly RowsOf[]): AsHeld<T> => ({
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

/**
 * Which version of the data to read. An answer from the current one is as held, since a correction that
 * comes later takes something out of it.
 */
export interface Current {
  /** Leaves out what another record of the concept supersedes, such as a reading that was corrected. */
  readonly current?: boolean;
  /** Reads only what is stamped at or before this, corrections too, so the answer is the one of that time. */
  readonly asOf?: number;
}
export type Now = Current & { readonly current: true };
export type AnyVersion = Current & { readonly current?: false };

/** The corrections in a tile, as the row and the record it supersedes. A tile never changes. */
const corrections = new WeakMap<Tile, readonly (readonly [at: number, target: string])[]>();
function correctionsIn(tile: Tile): readonly (readonly [at: number, target: string])[] {
  let all = corrections.get(tile);
  if (!all) {
    all = Array.from({ length: tile.count }, (_, at) => at).flatMap((at) =>
      tile.refs(at).flatMap((x) => (x.role === SUPERSEDES ? [[at, x.target] as const] : [])),
    );
    corrections.set(tile, all);
  }
  return all;
}

/**
 * What was superseded when a log was last asked, by concept, with the corrections that said so: the name of
 * the tile of each, and its row. A tile itself would stay in memory with what its records say.
 */
const kept = new WeakMap<
  Readable,
  Map<
    string,
    {
      readonly by: readonly (readonly [tile: string, at: number])[];
      readonly old: ReadonlySet<string>;
    }
  >
>();

/**
 * The records of a concept that another of it supersedes. All of it is looked through: a correction may be
 * stamped later than what it corrects, be about another entity, or have been redacted since. While the
 * corrections are the same ones, so is the set.
 */
export async function superseded(
  log: Readable,
  concept: string,
  asOf?: number,
): Promise<ReadonlySet<string>> {
  const by: (readonly [tile: string, at: number])[] = [];
  const targets: string[] = [];
  const parts = await log.parts([concept], asOf === undefined ? {} : { '@stamp': [null, asOf] });
  for (const { tile, rows, closed } of parts) {
    const found = correctionsIn(tile);
    if (found.length === 0) continue;
    const shut = closedRows(closed);
    // Most often every row counts, and then none has to be looked for.
    const here = rows.length + shut.length === tile.count ? null : new Set([...rows, ...shut]);
    for (const [at, target] of found)
      if ((!here || here.has(at)) && (asOf === undefined || (tile.stamps[at] as number) <= asOf)) {
        by.push([tile.id, at]);
        targets.push(target);
      }
  }
  if (asOf !== undefined) return new Set(targets);
  let all = kept.get(log);
  if (!all) kept.set(log, (all = new Map()));
  const had = all.get(concept);
  if (
    had?.by.length === by.length &&
    had.by.every(([t, at], i) => t === by[i]?.[0] && at === by[i][1])
  )
    return had.old;
  const old = new Set(targets);
  all.set(concept, { by, old });
  return old;
}

/** For a set of superseded records, which rows of a tile are among them. */
const marks = new WeakMap<ReadonlySet<string>, WeakMap<Tile, Uint8Array>>();
function marksOf(tile: Tile, old: ReadonlySet<string>): Uint8Array {
  let of = marks.get(old);
  if (!of) marks.set(old, (of = new WeakMap()));
  let marked = of.get(tile);
  if (!marked) of.set(tile, (marked = Uint8Array.from(tile.ids, (id) => (old.has(id) ? 1 : 0))));
  return marked;
}

/** The parts without the rows of these records. The set may not change after. */
export const without = (parts: readonly Part[], old: ReadonlySet<string>): Part[] =>
  old.size === 0
    ? [...parts]
    : parts.map((p) => {
        const { tile, rows } = p;
        // For a few rows of a tile it is not worth a look at all of it.
        if (rows.length * 4 < tile.count)
          return { ...p, rows: rows.filter((at) => !old.has(tile.ids[at] as string)) };
        const marked = marksOf(tile, old);
        return { ...p, rows: rows.filter((at) => marked[at] === 0) };
      });

/** As `among`, of the version asked for. */
export async function amongNow(
  log: Readable,
  concept: string,
  f: Among & Current,
): Promise<Part[]> {
  const { current, asOf, ...rest } = f;
  const to = Math.min(f.to ?? Infinity, asOf ?? Infinity);
  const parts = await among(log, concept, { ...rest, ...(to !== Infinity && { to }) });
  return current ? without(parts, await superseded(log, concept, asOf)) : parts;
}

/** Parts read one after another as one set of records, each once. */
export function together(parts: readonly Part[]): Part[] {
  const all = new Map<string, { readonly part: Part; readonly rows: Set<number> }>();
  for (const part of parts) {
    const had = all.get(part.tile.id);
    if (had) for (const at of part.rows) had.rows.add(at);
    else all.set(part.tile.id, { part, rows: new Set(part.rows) });
  }
  return [...all.values()].map(({ part, rows }) => ({ ...part, rows: [...rows] }));
}

/** The answer with the standing that its version gives it. */
export const standing = <T>(
  q: Current,
  value: T,
  parts: readonly RowsOf[],
): Settled<T> | AsHeld<T> => (q.current ? asHeld(value, parts) : settled(value, parts));
