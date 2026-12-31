/**
 * Time series: a number in the records of a concept, followed along their stamps. A record may hold one
 * number, or a stretch of them at an even step, and every reader here takes both alike.
 *
 * Bounds such as a count, a least and a greatest are settled, since a record that comes late can only
 * widen them. A mean, a percentile, the latest value and a change from one point to the next can all be
 * moved by a late record, so they are as held.
 *
 * @module
 */

import type { Part, Readable } from '../kernel/log.ts';
import type { Tile } from '../kernel/tile.ts';
import {
  among,
  amongNow,
  asHeld,
  rowsIn,
  settled,
  together,
  type Among,
  type AsHeld,
  type Current,
  type Settled,
} from './answer.ts';

/**
 * Which numbers to follow over time: those at `path` in the records of a concept. A record without a number
 * there is passed over.
 */
export interface Points extends Among {
  readonly concept: string;
  /** The number to follow, or where a record holds a stretch, the list of them. */
  readonly path: string;
  /**
   * The time from one number of a stretch to the next, in the units of the stamps, or the path that says
   * so in the body. The last number is of the record's stamp, since a stretch is recorded when it ends.
   * Without a step a list is passed over.
   */
  readonly step?: number | string;
  /**
   * The longest time that a stretch spans, if there is a rule. With it, asking for an early time leaves
   * out what was recorded much later. What a longer stretch has at that time is then missed.
   */
  readonly longest?: number;
}

/** Numbers over time, gathered into buckets of one length. */
export interface Series extends Points {
  /** The length of a bucket, in the units of the records' stamps. */
  readonly every: number;
  /**
   * How far local time is ahead of the stamps, in their units, so that a day begins at local midnight.
   * At UTC+01:00 with stamps in milliseconds that is 3_600_000.
   */
  readonly offset?: number;
}

/** One number, with the record it is from, whose it is and its stamp. */
export interface Point {
  readonly id: string;
  /** Its place in the stretch, from 0, when the record holds one. */
  readonly place?: number;
  readonly entity: string;
  readonly at: number;
  readonly value: number;
}

/** How many numbers fell in one bucket, and the least and greatest of them. */
export interface Bucket {
  /** Where the bucket begins. */
  readonly at: number;
  readonly count: number;
  readonly least: number;
  readonly greatest: number;
}

/** A bucket with everything a chart needs of it. */
export interface Window extends Bucket {
  readonly mean: number;
  readonly sum: number;
  readonly first: number;
  readonly last: number;
  /** The standard deviation of these values, zero for one of them. */
  readonly deviation: number;
  /** For each percentile asked for, the smallest value that at least that share does not exceed. */
  readonly percentiles: Readonly<Record<string, number>>;
}

/** A stretch without a value, given when gaps are asked for. */
export interface Gap {
  readonly at: number;
  readonly count: 0;
  /** What the way of filling gives, or `null` when there is nothing to fill from. */
  readonly filled: number | null;
}

const order = (a: Point, b: Point): number =>
  a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : (a.place ?? 0) - (b.place ?? 0));

/** Tells `found` every number of a record that is of the time asked for. `place` is null when it is no list. */
export function eachNumber(
  tile: Tile,
  row: number,
  { path, step, from = -Infinity, to = Infinity }: Omit<Points, 'concept'>,
  found: (at: number, value: number, place: number | null) => void,
): void {
  const stamp = tile.stamps[row] as number;
  const every = typeof step === 'string' ? tile.value(step, row) : step;
  const list = step === undefined ? null : tile.cells(path, row);
  if (!list) {
    const value = stamp >= from && stamp <= to ? tile.value(path, row) : null;
    if (typeof value === 'number' && Number.isFinite(value)) found(stamp, value, null);
    return;
  }
  if (typeof every !== 'number' || !(every > 0 && Number.isFinite(every))) return;
  const last = list.length - 1;
  // One place more on either side, and the time decides, since a step may have a fraction.
  const first = Math.max(0, Math.floor(last - (stamp - from) / every) - 1);
  const end = Math.min(last, Math.ceil(last - (stamp - to) / every) + 1);
  for (let i = first; i <= end; i++) {
    const at = stamp - (last - i) * every;
    const value = list[i] as number;
    if (at >= from && at <= to && Number.isFinite(value)) found(at, value, i);
  }
}

/** The same of all these records, in no order. */
function eachIn(
  parts: readonly Part[],
  q: Points,
  found: (tile: Tile, row: number, at: number, value: number, place: number | null) => void,
): void {
  for (const [tile, row] of rowsIn(parts))
    eachNumber(tile, row, q, (at, value, place) => found(tile, row, at, value, place));
}

function pointsIn(parts: readonly Part[], q: Points): Point[] {
  const out: Point[] = [];
  eachIn(parts, q, (tile, row, at, value, place) =>
    out.push({
      id: tile.ids[row] as string,
      ...(place !== null && { place }),
      entity: tile.entities[row] as string,
      at,
      value,
    }),
  );
  return out.sort(order);
}

/** The records that may hold a number of the time asked for. A stretch that ends later may have begun by then. */
function near(q: Points & Current): Among & Current {
  const { to, step, longest = Infinity, ...rest } = q;
  const end = to === undefined ? Infinity : step === undefined ? to : to + longest;
  return { ...rest, ...(end !== Infinity && { to: end }) };
}

const partsOf = (log: Readable, q: Points & Current): Promise<Part[]> =>
  amongNow(log, q.concept, near(q));

/** Every value, oldest first. */
export async function points(log: Readable, q: Points): Promise<Settled<Point[]>> {
  const parts = await among(log, q.concept, near(q));
  return settled(pointsIn(parts, q), parts);
}

/** Where the bucket of a time begins. */
function bucketOf({ every, offset = 0 }: Series): (at: number) => number {
  if (!(every > 0 && Number.isFinite(every))) throw new Error('a bucket has a length');
  return (at) => Math.floor((at + offset) / every) * every - offset;
}

/** The numbers of a bucket. A long recording has too many to make a `Point` of each. */
interface Group {
  readonly values: readonly number[];
  readonly first: Point;
  readonly last: Point;
}
function grouped(parts: readonly Part[], q: Series): [at: number, Group][] {
  const begins = bucketOf(q);
  /** An end of a bucket. Most numbers of a stretch are one for a moment, so a `Point` is made only at last. */
  interface End {
    tile: Tile;
    row: number;
    at: number;
    value: number;
    place: number | null;
  }
  const point = ({ tile, row, at, value, place }: End): Point => ({
    id: tile.ids[row] as string,
    ...(place !== null && { place }),
    entity: tile.entities[row] as string,
    at,
    value,
  });
  const out = new Map<
    number,
    { readonly values: number[]; readonly first: End; readonly last: End }
  >();
  /** Takes this number for the end when it lies further that way. */
  const ends = (
    end: End,
    way: 1 | -1,
    tile: Tile,
    row: number,
    at: number,
    value: number,
    place: number | null,
  ): void => {
    const away = (at - end.at) * way;
    if (away < 0) return;
    if (away === 0 && order(point({ tile, row, at, value, place }), point(end)) * way <= 0) return;
    end.tile = tile;
    end.row = row;
    end.at = at;
    end.value = value;
    end.place = place;
  };
  let [begin, group] = [NaN, out.get(NaN)];
  eachIn(parts, q, (tile, row, at, value, place) => {
    const here = begins(at);
    if (here !== begin) [begin, group] = [here, out.get(here)];
    if (!group) {
      const end = { tile, row, at, value, place };
      out.set(here, (group = { values: [value], first: { ...end }, last: end }));
      return;
    }
    group.values.push(value);
    ends(group.first, -1, tile, row, at, value, place);
    ends(group.last, 1, tile, row, at, value, place);
  });
  return [...out]
    .sort(([x], [y]) => x - y)
    .map(([at, { values, first, last }]) => [
      at,
      { values, first: point(first), last: point(last) },
    ]);
}

/** Smallest first, so devices that hold the same records add up to the same last digit. */
const sorted = (xs: ArrayLike<number>): Float64Array => new Float64Array(xs).sort();
const total = (xs: Float64Array): number => xs.reduce((a, b) => a + b, 0);

/**
 * One bucket for each stretch of time that has a number. Each is a set of bounds: at least this
 * many, a least at most this, a greatest at least this. A bucket stays and its bounds only widen.
 */
export async function buckets(log: Readable, s: Series): Promise<Settled<Bucket[]>> {
  const parts = await among(log, s.concept, near(s));
  const begins = bucketOf(s);
  const out = new Map<number, { at: number; count: number; least: number; greatest: number }>();
  eachIn(parts, s, (_, __, time, value) => {
    const at = begins(time);
    const b = out.get(at);
    if (!b) return void out.set(at, { at, count: 1, least: value, greatest: value });
    b.count++;
    if (value < b.least) b.least = value;
    if (value > b.greatest) b.greatest = value;
  });
  return settled(
    [...out.values()].sort((a, b) => a.at - b.at),
    parts,
  );
}

/** What `windows` works out for each bucket, and what it does where there is none. */
export interface WindowQuery extends Series, Current {
  /** Percentiles to work out, each above 0 and at most 100. */
  readonly percentiles?: readonly number[];
  /**
   * Gives the stretches without a value too: empty, with the last mean before them, or on a straight
   * line between the means on either side. The gaps are those between the first and the last bucket.
   */
  readonly gaps?: 'show' | 'previous' | 'linear';
}

/** Gaps given in one answer. More is taken for a mistake in the length of a bucket. */
const MOST_GAPS = 100_000;

/** Buckets with everything a chart needs. */
export async function windows(log: Readable, q: WindowQuery): Promise<AsHeld<(Window | Gap)[]>> {
  for (const p of q.percentiles ?? [])
    if (!(p > 0 && p <= 100)) throw new Error('a percentile is above 0 and at most 100');
  const parts = await partsOf(log, q);
  const full = grouped(parts, q).map(([at, { values: all, first, last }]): Window => {
    const values = sorted(all);
    const sum = total(values);
    const mean = sum / values.length;
    const spread = sorted(values.map((x) => (x - mean) ** 2));
    return {
      at,
      count: values.length,
      least: values[0] as number,
      greatest: values[values.length - 1] as number,
      sum,
      mean,
      first: first.value,
      last: last.value,
      deviation: Math.sqrt(total(spread) / values.length),
      percentiles: Object.fromEntries(
        (q.percentiles ?? []).map((p) => [
          String(p),
          values[Math.ceil((p * values.length) / 100) - 1] as number,
        ]),
      ),
    };
  });
  if (!q.gaps) return asHeld(full, parts);
  const out: (Window | Gap)[] = [];
  for (const w of full) {
    const before = out.at(-1) as Window | undefined;
    if (before) {
      const steps = Math.round((w.at - before.at) / q.every);
      if (out.length + steps > MOST_GAPS + full.length)
        throw new Error('there are too many gaps to show; ask for longer buckets');
      for (let i = 1; i < steps; i++)
        out.push({
          at: before.at + i * q.every,
          count: 0,
          filled:
            q.gaps === 'show'
              ? null
              : q.gaps === 'previous'
                ? before.mean
                : before.mean + ((w.mean - before.mean) * i) / steps,
        });
    }
    out.push(w);
  }
  return asHeld(out, parts);
}

/** Each bucket's bounds and its mean. */
export async function means(
  log: Readable,
  s: Series & Current,
): Promise<AsHeld<(Bucket & { readonly mean: number })[]>> {
  const answer = await windows(log, { ...s, percentiles: [] });
  return {
    ...answer,
    value: (answer.value as Window[]).map(({ at, count, least, greatest, mean }) => ({
      at,
      count,
      least,
      greatest,
      mean,
    })),
  };
}

/** The last value of each entity, up to `to` when that is given. */
export async function latest(log: Readable, q: Points & Current): Promise<AsHeld<Point[]>> {
  const parts = await partsOf(log, q);
  const last = new Map<string, Point>();
  for (const p of pointsIn(parts, q)) last.set(p.entity, p);
  return asHeld(
    [...last.values()].sort((a, b) => (a.entity < b.entity ? -1 : 1)),
    parts,
  );
}

/** A number, and how it differs from the one before it. */
export interface Change extends Point {
  /** The value before this one, of the same entity. */
  readonly before: Point;
  readonly change: number;
  /** The change in each `per` of time, or `null` when both have one stamp. */
  readonly rate: number | null;
}

/** How each value differs from the one before it, entity by entity. `per` is a unit of time for the rate. */
export async function changes(
  log: Readable,
  q: Points & Current & { readonly per?: number },
): Promise<AsHeld<Change[]>> {
  const per = q.per ?? 1;
  if (!(per > 0)) throw new Error('a rate is over some time');
  const parts = await partsOf(log, q);
  const last = new Map<string, Point>();
  const out: Change[] = [];
  for (const p of pointsIn(parts, q)) {
    const before = last.get(p.entity);
    last.set(p.entity, p);
    if (!before) continue;
    const change = p.value - before.value;
    out.push({
      ...p,
      before,
      change,
      rate: p.at === before.at ? null : (change * per) / (p.at - before.at),
    });
  }
  return asHeld(out, parts);
}

/** For each value, the mean of its entity's values in the stretch `over` that ends with it. */
export async function moving(
  log: Readable,
  q: Points & Current & { readonly over: number },
): Promise<AsHeld<(Point & { readonly mean: number; readonly count: number })[]>> {
  if (!(q.over > 0)) throw new Error('a moving mean is over some time');
  // Values before `from` belong to the first stretches, so they are read and not given back.
  const from = q.from === undefined ? {} : { from: q.from - q.over };
  const wide = { ...q, ...from };
  const parts = await partsOf(log, wide);
  const held = new Map<string, Point[]>();
  const out: (Point & { mean: number; count: number })[] = [];
  for (const p of pointsIn(parts, wide)) {
    const recent = (held.get(p.entity) ?? []).filter((x) => x.at > p.at - q.over);
    recent.push(p);
    held.set(p.entity, recent);
    if (q.from === undefined || p.at >= q.from)
      out.push({
        ...p,
        count: recent.length,
        mean: total(sorted(recent.map((x) => x.value))) / recent.length,
      });
  }
  return asHeld(out, parts);
}

/** A number of one series beside the latest of another. */
export interface Match {
  readonly left: Point;
  /** The other series' last value at or before it, for the same entity, if one is near enough. */
  readonly right: Point | null;
}

/** Puts beside each value of one series the latest of another, such as a setting beside a measurement. */
export async function matched(
  log: Readable,
  q: {
    readonly left: Points & Current;
    readonly right: Points & Current;
    /** How old the right value may be. */
    readonly most?: number;
  },
): Promise<AsHeld<Match[]>> {
  const [left, right] = await Promise.all([partsOf(log, q.left), partsOf(log, q.right)]);
  const by = new Map<string, Point[]>();
  for (const p of pointsIn(right, q.right)) {
    const list = by.get(p.entity);
    if (list) list.push(p);
    else by.set(p.entity, [p]);
  }
  const next = new Map<string, number>();
  const value = pointsIn(left, q.left).map((p): Match => {
    const list = by.get(p.entity) ?? [];
    let i = next.get(p.entity) ?? 0;
    while (i < list.length && (list[i] as Point).at <= p.at) i++;
    next.set(p.entity, i);
    const found = list[i - 1];
    return {
      left: p,
      right: found && p.at - found.at <= (q.most ?? Infinity) ? found : null,
    };
  });
  // One concept read twice is one set of records.
  return asHeld(value, together([...left, ...right]));
}
