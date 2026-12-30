/**
 * What a request needs before its answer may stand, by Complete CALM (Hellerstein 2026, arXiv
 * 2602.09435 v6, Theorem 2): answers agree on every device exactly when more records only ever
 * extend an answer. The input grows by inclusion of records, and each answer has an order that says
 * what extending it means (`answerExtends`).
 *
 * A request that is not monotone needs a commitment, and there are three kinds, the paper's three
 * recurring patterns: **order** concurrent records, **choose** one of competing values, and
 * **close** an input, so that a record outside the cut no longer counts.
 *
 * This is read off the request and the schema alone, never off a store, so no backend can change it.
 *
 * @module
 */

import { hasLater, modelOf, type Model, type Schema } from './schema.ts';
import {
  RequestError,
  columnOf,
  type Include,
  type ReadRequest,
  type RelationTest,
  type Where,
} from './request.ts';

/** What a commitment settles: which records count (`close`), which value holds (`choose`), or in what order they count (`order`). */
export type CommitmentKind = 'close' | 'choose' | 'order';

/** Whether a read's answer can stand by itself (`free`), or waits for a commitment, and why. */
export type Need =
  | { readonly standing: 'free' }
  | { readonly standing: 'commitment'; readonly kind: CommitmentKind; readonly why: string };

const FREE: Need = { standing: 'free' };
const needs = (kind: CommitmentKind, why: string): Need => ({ standing: 'commitment', kind, why });

const model = (schema: Schema, name: string): Model => {
  const m = modelOf(schema, name);
  if (!m) throw new RequestError('request.concept', `no concept ${name}`);
  return m;
};

/** What a read needs before its answer may stand. */
export function needOf(schema: Schema, r: ReadRequest): Need {
  const m = model(schema, r.concept);
  if (r.op === 'findUnique')
    return Object.hasOwn(r.args.where, 'id')
      ? FREE
      : needs('choose', 'one of the records claiming this value is chosen');

  if (r.op !== 'findMany' && m.bound && r.args._sum && Object.hasOwn(r.args._sum, m.bound.field)) {
    const w = r.args.where ?? {};
    const alone = Object.keys(w).length === 1 && typeof w['entity'] === 'string';
    if (r.op !== 'aggregate' || !alone || r.args.asOf !== undefined || r.args.under !== undefined)
      throw new RequestError(
        'args',
        `the sum of ${m.bound.field} is bounded, so it is read whole for one entity: aggregate with where { entity } alone`,
      );
    return needs('order', `an entry counts at its place in the order, while the sum stays bounded`);
  }

  const live = r.args.versions !== 'all';
  const hiding = [...hidden(schema, r)].find((n) => hasLater(model(schema, n)));
  if (live && hiding !== undefined)
    return needs('close', `a later record can replace or end a ${hiding} record`);
  if (r.args.where && !monotone(schema, m, r.args.where, true))
    return needs('close', 'the filter asks that no related record exists');
  if (r.op === 'findMany')
    return r.args.take === undefined
      ? FREE
      : needs('close', 'a later record can push a row out of the first ones');
  if (r.args._avg) return needs('close', 'an average moves both ways');
  for (const f of Object.keys(r.args._sum ?? {}))
    if (signOf(m, f) === null)
      return needs('close', `${f} takes both signs, so its sum moves both ways`);
  return FREE;
}

/** Which way a running sum of the field moves: `1` up, `-1` down, `null` either way. */
export function signOf(m: Model, field: string): 1 | -1 | null {
  const f = Object.hasOwn(m.fields, field) ? m.fields[field] : undefined;
  if (f?.type !== 'number') return null;
  if (f.min !== undefined && f.min >= 0) return 1;
  return f.max !== undefined && f.max <= 0 ? -1 : null;
}

/**
 * Whether a filter, once true of a record, stays true as records arrive (`up`), or once false stays
 * false (`!up`). Fields never change, so only relation tests can move.
 */
function monotone(schema: Schema, m: Model, w: Where, up: boolean): boolean {
  return Object.entries(w).every(([k, v]) => {
    if (k === 'AND' || k === 'OR')
      return (v as readonly Where[]).every((x) => monotone(schema, m, x, up));
    if (k === 'NOT') return monotone(schema, m, v as Where, !up);
    if (columnOf(m, k)) return true;
    const target = model(schema, (m.relations?.[k] as { concept: string }).concept);
    const t = v as RelationTest;
    return (
      (t.some === undefined || (up && monotone(schema, target, t.some, up))) &&
      (t.none === undefined || (!up && monotone(schema, target, t.none, !up))) &&
      (t.every === undefined || (!up && monotone(schema, target, t.every, up)))
    );
  });
}

/** Walks every relation a request reads. */
function relations(
  schema: Schema,
  r: ReadRequest,
  visit: (kind: 'one' | 'many', concept: string) => void,
): void {
  const inWhere = (m: Model, w: Where): void => {
    for (const [k, v] of Object.entries(w)) {
      if (k === 'AND' || k === 'OR') (v as readonly Where[]).forEach((x) => inWhere(m, x));
      else if (k === 'NOT') inWhere(m, v as Where);
      else if (!columnOf(m, k)) {
        const rel = m.relations?.[k];
        if (!rel) continue;
        visit(rel.kind, rel.concept);
        for (const inner of Object.values(v as RelationTest))
          if (inner) inWhere(model(schema, rel.concept), inner as Where);
      }
    }
  };
  const inInclude = (m: Model, i: Include): void => {
    for (const [k, v] of Object.entries(i)) {
      const rel = m.relations?.[k];
      if (!rel) continue;
      visit(rel.kind, rel.concept);
      if (v !== true && v.include) inInclude(model(schema, rel.concept), v.include);
    }
  };
  const m = model(schema, r.concept);
  if (r.op !== 'findUnique' && r.args.where) inWhere(m, r.args.where);
  if (r.op === 'findMany' && r.args.include) inInclude(m, r.args.include);
}

/**
 * The concepts whose replaced and ended records a live read hides. A `one` relation names a record
 * by its id, so it is read as named, with its marks, whatever came later.
 */
function hidden(schema: Schema, r: ReadRequest): Set<string> {
  const out = new Set([r.concept]);
  relations(schema, r, (kind, concept) => {
    if (kind === 'many') out.add(concept);
  });
  return out;
}

/** What a read touches: its concepts, and its entities when the filter names them. */
export interface Scope {
  readonly concepts: readonly string[];
  readonly entities: readonly string[] | null;
}

/** The concepts whose rows a read shows or tests. */
export function conceptsRead(schema: Schema, r: ReadRequest): Set<string> {
  const concepts = new Set([r.concept]);
  relations(schema, r, (_kind, concept) => concepts.add(concept));
  return concepts;
}

/** The concepts a read touches, and its entities when its filter names them. */
export function scopeOf(schema: Schema, r: ReadRequest): Scope {
  const concepts = conceptsRead(schema, r);
  // A related record may be about another entity, so only a read of one concept is narrowed.
  const alone = concepts.size === 1;
  // What ends a record counts with its request, which is about the same entity.
  for (const c of [...concepts]) {
    const { delete: asked } = model(schema, c);
    if (typeof asked === 'string') concepts.add(asked);
  }
  const e = alone && r.op !== 'findUnique' ? r.args.where?.['entity'] : undefined;
  const t = typeof e === 'object' && e !== null ? (e as { equals?: string; in?: string[] }) : null;
  const named = typeof e === 'string' ? [e] : t?.equals !== undefined ? [t.equals] : t?.in;
  return {
    concepts: [...concepts].sort(),
    entities: named === undefined ? null : [...new Set(named)].sort(),
  };
}

/** Whether a close over `outer` settles a read of `inner`. */
export const covers = (outer: Scope, inner: Scope): boolean =>
  inner.concepts.every((c) => outer.concepts.includes(c)) &&
  (outer.entities === null ||
    (inner.entities !== null && inner.entities.every((e) => outer.entities?.includes(e))));

type Obj = Readonly<Record<string, unknown>>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);

/**
 * The order on free answers: whether `b` says everything `a` said. A list of rows grows by
 * inclusion and is matched by row (its order is presentation); an unheld record (`null`) says
 * nothing; `atLeast` only rises and `atMost` only falls; everything else stays equal.
 */
export function answerExtends(a: unknown, b: unknown): boolean {
  if (a === null) return true;
  if (Array.isArray(a))
    return Array.isArray(b) && a.every((x) => b.some((y) => sameItem(x, y) && answerExtends(x, y)));
  if (!isObj(a)) return a === b;
  if (!isObj(b)) return false;
  if (typeof a['atLeast'] === 'number')
    return typeof b['atLeast'] === 'number' && b['atLeast'] >= a['atLeast'];
  if (typeof a['atMost'] === 'number')
    return typeof b['atMost'] === 'number' && b['atMost'] <= a['atMost'];
  return Object.keys(a).every((k) => Object.hasOwn(b, k) && answerExtends(a[k], b[k]));
}

/** Rows match by id, groups by their key, plain values by equality. */
function sameItem(a: unknown, b: unknown): boolean {
  if (!isObj(a) || !isObj(b)) return a === b;
  return 'id' in a ? a['id'] === b['id'] : JSON.stringify(a['by']) === JSON.stringify(b['by']);
}
