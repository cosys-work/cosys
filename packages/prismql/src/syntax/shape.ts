/**
 * What the syntaxes share: a request with what its answer is made into, and the part of a row a call asked for.
 *
 * @module
 */

import type { Request } from '../request.ts';

/** What a query is held to at compile time when it is refused: a type nothing has, which says why. */
export interface No<Why extends string> {
  readonly refused: Why;
}

/** A call read into PrismQL: the request that is run, and what its answer is turned into. */
export interface Asked {
  readonly request: Request;
  readonly answer: (value: unknown) => unknown;
}

/** The columns and relations of a row that were asked for. */
export interface Part {
  /** `null` for every column. */
  readonly columns: ReadonlySet<string> | null;
  readonly relations: Readonly<Record<string, Part>>;
}
export const WHOLE: Part = { columns: null, relations: {} };

type Row = Readonly<Record<string, unknown>>;

/** The id and the marks stay, as in every row of PrismQL. */
const KEPT = ['id', 'replacedBy', 'endedBy'];

export function partOf(row: unknown, part: Part): unknown {
  if (Array.isArray(row)) return row.map((x) => partOf(x, part));
  if (row === null) return null;
  return Object.fromEntries(
    Object.entries(row as Row).flatMap(([k, v]) =>
      Object.hasOwn(part.relations, k)
        ? [[k, partOf(v, part.relations[k] as Part)]]
        : part.columns === null || part.columns.has(k) || KEPT.includes(k)
          ? [[k, v]]
          : [],
    ),
  );
}

/** The `include` that reads every relation a part names. */
export function includeOf(part: Part): Record<string, unknown> | undefined {
  const all = Object.entries(part.relations);
  if (all.length === 0) return undefined;
  return Object.fromEntries(
    all.map(([k, inner]) => {
      const deeper = includeOf(inner);
      return [k, deeper ? { include: deeper } : true];
    }),
  );
}

/** Drops the keys that hold `undefined`. */
export const present = (x: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined));

type Filter = Readonly<Record<string, unknown>>;
/**
 * One filter that asks all of these. They are laid into one object where no key repeats, so that a
 * read of one entity still says so at the top, which is what a close and a bounded sum look at.
 */
export function all(parts: readonly Filter[]): Filter {
  const flat = parts.flatMap((p) =>
    Object.keys(p).length === 1 && Array.isArray(p['AND']) ? (p['AND'] as Filter[]) : [p],
  );
  const keys = flat.flatMap((p) => Object.keys(p));
  return new Set(keys).size === keys.length ? Object.assign({}, ...flat) : { AND: flat };
}
