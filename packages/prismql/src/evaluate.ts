/**
 * What a read means: a pure function of a set of records. Every backend's answers come from here,
 * so two backends holding the same records give the same answer.
 *
 * @module
 */

import { canonical, conceptKey, targets, type Rec } from '@cosys/meta';

import { signOf } from './calm.ts';
import type {
  AggregateArgs,
  FindManyArgs,
  Include,
  ReadRequest,
  RelationTest,
  Scalar,
  Test,
  Where,
} from './request.ts';
import { ALL, columnOf, EVERYTHING } from './request.ts';
import { hasLater, modelOf, type Model, type Relation, type Schema } from './schema.ts';

/** A record as a read gives it: its columns and fields by name. */
export type Row = Readonly<Record<string, unknown>> & { readonly id: string };

type Body = Readonly<Record<string, Scalar>>;

/** An entry has a body; a retraction has none and is never a row. */
export const isRow = (r: Rec): boolean => targets(r, 'retracts').length === 0;

/**
 * Whether this device cannot open a record, as one that was redacted. It has no entity then, and says nothing of what it held.
 * Its concept and refs stay readable, so what it replaced, ended or asked for stays so.
 */
export const isClosed = (r: Rec): boolean => r.entity === '';

/**
 * Whether a request asks for a record to be ended: it lists the record, or it asks for everything about its entity and was
 * not made before the record. One that says both or neither asks for nothing.
 */
export function asksFor(request: Rec, r: Rec): boolean {
  const asked = targets(request, 'asks');
  const fits = isClosed(request) || request.entity === r.entity;
  if (asked.includes(ALL)) return fits && asked.length === 1 && r.stamp <= request.stamp;
  return fits && asked.includes(r.id);
}

/** A later record and one that it replaces or ends. */
export const pairOf = (x: Rec, target: string): string => `${x.id} ${target}`;

/** A set of records, indexed for one read. */
export class Held {
  /** Those that are open. */
  readonly records: readonly Rec[];
  private readonly closed: readonly Rec[];
  private readonly byId = new Map<string, Rec>();
  private readonly byTarget = new Map<string, Rec[]>();
  /** For a concept whose records are ended at a request: the concept of that request. */
  private readonly asked = new Map<string, string>();

  constructor(
    readonly schema: Schema,
    records: readonly Rec[],
    asOf = Number.POSITIVE_INFINITY,
    /** Pairs of a later record and one it names, where an author behind the first had no say over the second. */
    private readonly isVoid: ReadonlySet<string> = new Set(),
  ) {
    for (const m of Object.values(schema)) {
      const request = typeof m.delete === 'string' ? modelOf(schema, m.delete) : undefined;
      if (request) this.asked.set(conceptKey(m.concept), conceptKey(request.concept));
    }
    const all = records.filter((r) => r.stamp <= asOf).sort(canonical);
    this.records = all.filter((r) => !isClosed(r));
    this.closed = all.filter(isClosed);
    for (const r of all) {
      this.byId.set(r.id, r);
      for (const x of r.refs) {
        const list = this.byTarget.get(x.target);
        if (list) list.push(r);
        else this.byTarget.set(x.target, [r]);
      }
    }
  }

  /** The closed records among `seen`: whoever asks is told that the answer relies on what they say of themselves. */
  get behind(): string[] {
    return this.seen.filter(isClosed).map((x) => x.id);
  }

  /** What an answer was read from: the open records, and the closed ones that replace, end or ask for the end of one. */
  get seen(): readonly Rec[] {
    if (this.closed.length === 0) return this.records;
    const later = this.closed.filter((x) =>
      x.refs.some(({ role, target }) => {
        const r = this.byId.get(target);
        return (role === 'supersedes' || role === 'retracts') && r && !isClosed(r);
      }),
    );
    const asked = new Set([...this.records, ...later].flatMap((x) => targets(x, 'answers')));
    return [...this.records, ...this.closed.filter((x) => later.includes(x) || asked.has(x.id))];
  }

  rows(m: Model): Rec[] {
    const key = conceptKey(m.concept);
    return this.records.filter((r) => r.concept === key && isRow(r));
  }

  /** The records that replace or end `r`. Only a record of its concept and entity can, or a closed one of its concept. */
  later(r: Rec, role: 'supersedes' | 'retracts'): string[] {
    return (this.byTarget.get(r.id) ?? [])
      .filter((x) => x.concept === r.concept && (x.entity === r.entity || isClosed(x)))
      .filter(
        (x) =>
          targets(x, role).includes(r.id) &&
          !this.isVoid.has(pairOf(x, r.id)) &&
          (role !== 'retracts' || this.isAsked(x, r)),
      )
      .map((x) => x.id);
  }

  /** Whether `x`, which ends `r`, counts: at once, or when it answers a held request for `r`, in whatever order the two came. */
  private isAsked(x: Rec, r: Rec): boolean {
    const concept = this.asked.get(x.concept);
    return (
      concept === undefined ||
      targets(x, 'answers').some((id) => {
        const request = this.byId.get(id);
        return request?.concept === concept && isRow(request) && asksFor(request, r);
      })
    );
  }

  isLive(r: Rec): boolean {
    return this.later(r, 'supersedes').length === 0 && this.later(r, 'retracts').length === 0;
  }

  /** The records a relation leads to. A `many` relation hides replaced records when `live`. */
  related(r: Rec, rel: Relation, live: boolean): Rec[] {
    const m = modelOf(this.schema, rel.concept) as Model;
    const key = conceptKey(m.concept);
    const found =
      rel.kind === 'one'
        ? targets(r, rel.role).flatMap((id) => this.byId.get(id) ?? [])
        : (this.byTarget.get(r.id) ?? []).filter((x) => targets(x, rel.role).includes(r.id));
    return found.filter(
      (x) =>
        x.concept === key &&
        isRow(x) &&
        !isClosed(x) &&
        (rel.kind === 'one' || !live || this.isLive(x)),
    );
  }
}

/** A record's value for a field or column; `undefined` when an optional field is absent. */
const valueOf = (r: Rec, name: string): Scalar | undefined =>
  name === 'id' || name === 'entity' || name === 'author' || name === 'stamp'
    ? r[name]
    : Object.hasOwn(r.body as Body, name)
      ? (r.body as Body)[name]
      : undefined;

const TESTS: { readonly [K in keyof Required<Test>]: (v: Scalar, t: never) => boolean } = {
  equals: (v, t: Scalar) => v === t,
  not: (v, t: Scalar) => v !== t,
  in: (v, t: readonly Scalar[]) => t.includes(v),
  notIn: (v, t: readonly Scalar[]) => !t.includes(v),
  lt: (v, t: Scalar) => v < t,
  lte: (v, t: Scalar) => v <= t,
  gt: (v, t: Scalar) => v > t,
  gte: (v, t: Scalar) => v >= t,
  contains: (v, t: string) => String(v).includes(t),
  startsWith: (v, t: string) => String(v).startsWith(t),
  endsWith: (v, t: string) => String(v).endsWith(t),
  isSet: (_v, t: boolean) => t,
};

/** An absent field passes `not`, `notIn` and `isSet: false`, and no other test. */
function passes(v: Scalar | undefined, t: Scalar | Test): boolean {
  if (typeof t !== 'object') return v === t;
  return Object.entries(t).every(([k, x]) =>
    v === undefined
      ? k === 'not' || k === 'notIn' || (k === 'isSet' && x === false)
      : TESTS[k as keyof Test](v, x as never),
  );
}

/** Whether a record passes a filter, given what is held. `live` leaves out related records that were replaced or ended. */
export function matches(h: Held, m: Model, r: Rec, w: Where, live: boolean): boolean {
  return Object.entries(w).every(([k, v]) => {
    if (k === 'AND') return (v as readonly Where[]).every((x) => matches(h, m, r, x, live));
    if (k === 'OR') return (v as readonly Where[]).some((x) => matches(h, m, r, x, live));
    if (k === 'NOT') return !matches(h, m, r, v as Where, live);
    if (columnOf(m, k)) return passes(valueOf(r, k), v as Scalar | Test);
    const rel = m.relations?.[k] as Relation;
    const target = modelOf(h.schema, rel.concept) as Model;
    const found = h.related(r, rel, live);
    const t = v as RelationTest;
    const is = (x: Rec, inner: Where): boolean => matches(h, target, x, inner, live);
    return (
      (t.some === undefined || found.some((x) => is(x, t.some as Where))) &&
      (t.none === undefined || !found.some((x) => is(x, t.none as Where))) &&
      (t.every === undefined || found.every((x) => is(x, t.every as Where)))
    );
  });
}

/** A record as a row, its marks beside it when `marked`. */
export function rowOf(
  h: Held,
  m: Model,
  r: Rec,
  marked: boolean,
  live = true,
  args: Pick<FindManyArgs, 'select' | 'include'> = {},
): Row {
  const all: Record<string, unknown> = {
    id: r.id,
    entity: r.entity,
    author: r.author,
    stamp: r.stamp,
    ...(r.body as Body),
    ...(m.asks && { asks: targets(r, 'asks').includes(ALL) ? EVERYTHING : targets(r, 'asks') }),
  };
  // The id stays, so two rows never look like one.
  const row: Record<string, unknown> = args.select
    ? Object.fromEntries(
        Object.entries(all).filter(([k]) => k === 'id' || Object.hasOwn(args.select as object, k)),
      )
    : all;
  if (marked && hasLater(m)) {
    row['replacedBy'] = h.later(r, 'supersedes');
    row['endedBy'] = h.later(r, 'retracts');
  }
  for (const [k, v] of Object.entries(args.include ?? {}) as [string, Include[string]][]) {
    const rel = m.relations?.[k] as Relation;
    const target = modelOf(h.schema, rel.concept) as Model;
    const inner = v !== true && v.include ? { include: v.include } : {};
    const found = h
      .related(r, rel, live)
      .map((x) => rowOf(h, target, x, rel.kind === 'one' || !live, live, inner));
    row[k] = rel.kind === 'one' ? (found[0] ?? null) : found;
  }
  return row as Row;
}

const compare = (a: Scalar | undefined, b: Scalar | undefined): number =>
  a === b ? 0 : a === undefined ? 1 : b === undefined ? -1 : a < b ? -1 : 1;

const NAMES = ['_sum', '_avg', '_min', '_max'] as const;

/**
 * Aggregates over records. A `free` one states only what no later record can take back: a count, a
 * sum of one sign, a greatest and a least are given as `atLeast` or `atMost`.
 */
export function aggregates(
  m: Model,
  rs: readonly Rec[],
  a: AggregateArgs,
  free: boolean,
): Record<string, unknown> {
  const bound = (v: number | null, up: boolean): unknown =>
    !free || v === null ? v : up ? { atLeast: v } : { atMost: v };
  const out: Record<string, unknown> = {};
  if (a._count) out['_count'] = bound(rs.length, true);
  for (const name of NAMES) {
    if (!a[name]) continue;
    const of: Record<string, unknown> = {};
    for (const f of Object.keys(a[name])) {
      const vs = rs.map((r) => valueOf(r, f)).filter((v) => typeof v === 'number');
      const sum = vs.reduce((x, y) => x + y, 0);
      if (name === '_sum') of[f] = bound(sum, signOf(m, f) !== -1);
      else if (vs.length === 0) of[f] = null;
      else if (name === '_avg') of[f] = sum / vs.length;
      else if (name === '_max')
        of[f] = bound(
          vs.reduce((x, y) => Math.max(x, y)),
          true,
        );
      else
        of[f] = bound(
          vs.reduce((x, y) => Math.min(x, y)),
          false,
        );
    }
    out[name] = of;
  }
  return out;
}

/** The answer to a read over the records held. `free` marks aggregates as bounds. */
export function evaluate(h: Held, r: ReadRequest, free: boolean): unknown {
  const m = modelOf(h.schema, r.concept) as Model;
  if (r.op === 'findUnique') {
    const found = h.rows(m).find((x) => matches(h, m, x, r.args.where, false));
    return found ? rowOf(h, m, found, true, false) : null;
  }
  const live = r.args.versions !== 'all';
  const where = r.args.where ?? {};
  const rows = h.rows(m).filter((x) => (!live || h.isLive(x)) && matches(h, m, x, where, live));
  if (r.op === 'aggregate') return aggregates(m, rows, r.args, free);
  if (r.op === 'groupBy') {
    const groups = new Map<string, Rec[]>();
    for (const x of rows) {
      const key = JSON.stringify(r.args.by.map((k) => valueOf(x, k) ?? null));
      const held = groups.get(key);
      if (held) held.push(x);
      else groups.set(key, [x]);
    }
    return [...groups]
      .sort(([a], [b]) => compare(a, b))
      .map(([key, rs]) => ({
        by: Object.fromEntries(
          (JSON.parse(key) as unknown[]).map((v, i) => [r.args.by[i] as string, v]),
        ),
        ...aggregates(m, rs, r.args, free),
      }));
  }
  const order = (r.args.orderBy ?? []).flatMap((o) => Object.entries(o));
  // `rows` is in canonical order and the sort is stable, so ties fall the same way everywhere.
  const sorted = [...rows].sort((a, b) => {
    for (const [k, way] of order) {
      const c = compare(valueOf(a, k), valueOf(b, k));
      if (c !== 0) return way === 'asc' ? c : -c;
    }
    return 0;
  });
  return sorted.slice(0, r.args.take).map((x) => rowOf(h, m, x, !live, live, r.args));
}
