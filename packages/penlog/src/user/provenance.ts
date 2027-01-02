/**
 * Where the rows of an answer come from, and what that says of them. A row has one way or more to be derived, and each way is
 * the records that were joined to make it. Written with `+` between the ways and `·` between the records of each, that is the
 * row's provenance polynomial (Green, Karvounarakis and Tannen, 2007): `r1·s1 + r2·s1`.
 *
 * A semiring reads it. Each record is given a value, `times` joins those of one way, and `plus` joins the ways. A question that
 * is free asks nothing else of its rows, so reading the polynomial gives what the question would have given over records that carried those
 * values from the start. So a question is asked once, and its answer is read as a count, a cost, whom it rests on, or whether you trust it.
 *
 * @module
 */

import type { Lost } from '../kernel/log.ts';
import { SUM_PRODUCT, type Unital } from './arrays.ts';
import type { Marked, Total } from './marked.ts';
import { REACHED, WHY } from './paths.ts';
import type { SqlRow } from './sql.ts';
import type { Cell } from './table.ts';

/** A record that an answer rests on, as far as its tile names it. */
export interface Origin {
  readonly id: string;
  readonly concept: string;
  readonly author: string;
  readonly stamp: number;
}

/** One way to derive a row. */
export interface Derivation {
  /** The records joined to make it, in order. One that was joined to itself stands here twice. */
  readonly records: readonly string[];
  /** How many times this way gives the row. More than one only where a record has several rows. */
  readonly times: number;
  /** What it adds to each total of the row. */
  readonly adds: SqlRow;
}
export interface DerivedRow {
  /** The row. Rows that are alike are one. */
  readonly row: SqlRow;
  /** All of them, and never none. In one order on every device. */
  readonly ways: readonly Derivation[];
}
/** Every row of a settled answer with every way to derive it. Later records add rows and ways, and take none back. */
export interface Derived extends Lost {
  readonly kind: 'response';
  readonly standing: 'settled';
  readonly rows: readonly DerivedRow[];
  /** What the ways name, by id. */
  readonly sources: ReadonlyMap<string, Origin>;
  /** The columns that are totals. */
  readonly totals: readonly string[];
}

/** What to read provenance as: the value of a record, and how values are joined. */
export interface Reading<T> {
  readonly ring: Unital<T>;
  readonly of: (record: Origin) => T;
}

const bytesOf = new TextEncoder();
/** As the engine orders them: text by its bytes. */
function less(a: Exclude<Cell, null>, b: Exclude<Cell, null>): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return a < b;
  const [x, y] = [bytesOf.encode(a), bytesOf.encode(b)];
  const at = x.findIndex((v, i) => v !== y[i]);
  return at < 0
    ? x.length < y.length
    : at >= y.length
      ? false
      : (x[at] as number) < (y[at] as number);
}

/** One total of two, in any order. `null` adds nothing. */
function joined(total: Total, a: Cell, b: Cell, times: number): Cell {
  if (total === 'count') return (a as number) + (b === null ? 0 : times);
  if (a === null || b === null) return a ?? b;
  return less(a, b) === (total === 'max') ? b : a;
}

const textOrder = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The rows of a marked plan, with those that are alike made one. */
export function gathered(
  rows: readonly SqlRow[],
  { columns, marks, groups }: Omit<Marked, 'plan'>,
): DerivedRow[] {
  const totals = columns.filter((c) => c.total !== null);
  const keys = columns.filter((c) => c.total === null).map((c) => c.name);
  const found = new Map<
    string,
    { row: Record<string, Cell>; ways: Map<string, { way: Derivation; times: number }> }
  >();
  for (const one of rows) {
    const key = JSON.stringify([...keys, ...groups].map((n) => one[n]));
    let all = found.get(key);
    if (!all) {
      const none = (total: Total | null, n: string): Cell =>
        total === 'count' ? 0 : total ? null : (one[n] as Cell);
      const row = Object.fromEntries(columns.map(({ name, total }) => [name, none(total, name)]));
      found.set(key, (all = { row, ways: new Map() }));
    }
    for (const { name, total } of totals)
      all.row[name] = joined(total as Total, all.row[name] as Cell, one[name] as Cell, 1);
    const records = marks
      .flatMap((n) => (one[n] === null || one[n] === undefined ? [] : [one[n] as string]))
      .sort(textOrder);
    const adds = Object.fromEntries(totals.map(({ name }) => [name, one[name] as Cell]));
    const name = JSON.stringify([records, adds]);
    const had = all.ways.get(name);
    if (had) had.times++;
    else all.ways.set(name, { way: { records, times: 1, adds }, times: 1 });
  }
  return [...found]
    .sort(([a], [b]) => textOrder(a, b))
    .map(([, { row, ways }]) => ({
      row,
      ways: [...ways]
        .sort(([a], [b]) => textOrder(a, b))
        .map(([, { way, times }]) => ({ ...way, times })),
    }));
}

/** `x` added to itself until there are `n` of it. */
function often<T>({ zero, plus }: Unital<T>, x: T, n: number): T {
  let out = zero;
  for (
    let [left, power] = [n, x];
    left > 0;
    left = Math.floor(left / 2), power = plus(power, power)
  )
    if (left % 2 === 1) out = plus(out, power);
  return out;
}

const valueOf = (from: Derived, id: string): Origin => {
  const found = from.sources.get(id);
  if (!found) throw new Error(`no record ${id} is among the sources`);
  return found;
};

/** What each row is worth, in the order of `rows`. It says so of the row being there. Totals stay those of all its ways. */
export function readAs<T>(
  from: Derived,
  { ring, of }: Reading<T>,
): { readonly row: SqlRow; readonly worth: T }[] {
  const values = new Map<string, T>();
  const value = (id: string): T => {
    if (!values.has(id)) values.set(id, of(valueOf(from, id)));
    return values.get(id) as T;
  };
  return from.rows.map(({ row, ways }) => ({
    row,
    worth: ways
      .map((w) =>
        often(
          ring,
          w.records.map(value).reduce((a, b) => ring.times(a, b), ring.one),
          w.times,
        ),
      )
      .reduce((a, b) => ring.plus(a, b), ring.zero),
  }));
}

/** In how many ways a row is derived. */
export const COUNTED: Reading<number> = { ring: SUM_PRODUCT, of: () => 1 };
/** Each least set of records that gives the row by itself. */
export const SETS: Reading<readonly (readonly string[])[]> = {
  ring: WHY.ring,
  of: (r) => [[r.id]],
};
/** Whether someone finds the row who takes only what these authors wrote. `writtenBy` says the same of a question asked again. */
export const trusting = (authors: Iterable<string>): Reading<boolean> => {
  const taken = new Set(authors);
  return { ring: REACHED.ring, of: (r) => taken.has(r.author) };
};

/** Of levels from the most open to the most closed: both at once need the more closed one, and a choice only the more open. `null` is closed to all. */
export function levels<L extends string>(order: readonly L[]): Unital<L | null> {
  const [open] = order;
  if (open === undefined || new Set(order).size !== order.length)
    throw new Error('levels are named from the most open to the most closed, each once');
  const at = (x: L | null): number => {
    const found = x === null ? order.length : order.indexOf(x);
    if (found < 0) throw new Error(`${x} is not one of the levels ${order.join(', ')}`);
    return found;
  };
  return {
    zero: null,
    one: open,
    plus: (a, b) => (at(a) <= at(b) ? a : b),
    times: (a, b) => (at(a) >= at(b) ? a : b),
  };
}

/**
 * The level each row has by its records: that of the most closed one it needs. With several ways to derive a row, the most open of them
 * counts, since it gives the row by itself. A row with a total needs all of its ways. This only says so, and keeps nobody from reading the row.
 */
export function levelOf<L extends string>(
  from: Derived,
  order: readonly L[],
  of: (record: Origin) => L,
): { readonly row: SqlRow; readonly level: L }[] {
  const ring = levels(order);
  if (from.totals.length === 0)
    return readAs(from, { ring, of }).map(({ row, worth }) => ({ row, level: worth as L }));
  return from.rows.map(({ row, ways }) => ({
    row,
    level: ways
      .flatMap((w) => w.records.map((id) => of(valueOf(from, id)) as L | null))
      .reduce(ring.times, ring.one) as L,
  }));
}
