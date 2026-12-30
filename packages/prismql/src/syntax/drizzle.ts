/**
 * Drizzle's queries as JSON. It is the one `db.query` takes (relational queries, version 2):
 * `{ reading: { findMany: { where: { glucose: { gte: 180 } }, with: { patient: true } } } }`. Beside it stand
 * the builder's `select`, `insert`, `$count`, `update`, and `delete` of one record by its id. An `update` by `id` alone replaces
 * that version. By any other filter it is `updateMany`, and an `insert` with `onConflictDoUpdate` is `upsert`.
 *
 * A filter means what it means in SQL: a comparison with a field that has no value is neither true
 * nor false, so `ne` and `NOT` pass over records without one.
 *
 * @module
 */

import type {
  Body,
  Column,
  Columns,
  Data,
  IfUpsert,
  Marks as RowMarks,
  Num,
  Numbers,
  Relations,
  Target,
  Value,
} from '../client.ts';
import type { ManyOutcome, UpsertOutcome, WriteOutcome } from '../engine.ts';
import { fail, list, object, text } from '../guard.ts';
import { columnOf, type ReadOptions, type Request } from '../request.ts';
import { modelOf, type Field, type Model, type Schema, type VersionedModel } from '../schema.ts';
import { only } from './prisma.ts';
import { WHOLE, all, includeOf, partOf, present, type Asked, type Part } from './shape.ts';

// What the JSON may say.

type FieldTests<V> = {
  eq?: V;
  ne?: V;
  in?: readonly V[];
  notIn?: readonly V[];
  isNull?: true;
  isNotNull?: true;
  AND?: readonly (V | FieldTests<V>)[];
  OR?: readonly (V | FieldTests<V>)[];
  NOT?: V | FieldTests<V>;
} & (V extends string
  ? { [K in 'lt' | 'lte' | 'gt' | 'gte' | 'like' | 'notLike']?: string }
  : V extends number
    ? { [K in 'lt' | 'lte' | 'gt' | 'gte']?: number }
    : unknown);

/** A filter in Drizzle's JSON, typed by the schema. */
export type DrizzleWhere<S extends Schema, M extends Model> = {
  AND?: readonly DrizzleWhere<S, M>[];
  OR?: readonly DrizzleWhere<S, M>[];
  NOT?: DrizzleWhere<S, M>;
} & { [K in keyof Columns]?: Columns[K] | FieldTests<Columns[K]> } & {
  [K in keyof M['fields']]?: Value<M['fields'][K]> | FieldTests<Value<M['fields'][K]>>;
} & { [K in keyof Relations<M>]?: boolean | DrizzleWhere<S, Target<S, Relations<M>[K]>> };

/** What a row, or a related row, is asked to show. */
export interface DrizzlePart<S extends Schema, M extends Model> {
  columns?: { [K in Column<M>]?: boolean };
  with?: { [K in keyof Relations<M>]?: true | DrizzlePart<S, Target<S, Relations<M>[K]>> };
}
type Order<M extends Model> = { [K in Column<M>]?: 'asc' | 'desc' };
interface First<S extends Schema, M extends Model> extends DrizzlePart<S, M> {
  where?: DrizzleWhere<S, M>;
  orderBy?: Order<M>;
}
interface Many<S extends Schema, M extends Model> extends First<S, M> {
  limit?: number;
}
/** What one name of `select({ … })` shows: a column, or a fold over the rows. */
type Shown<M extends Model> =
  | Column<M>
  | { count: true }
  | { [F in 'sum' | 'avg' | 'min' | 'max']: { [K in F]: Numbers<M> } }[
      'sum' | 'avg' | 'min' | 'max'];
interface Select<S extends Schema, M extends Model> {
  fields?: { [name: string]: Shown<M> };
  where?: DrizzleWhere<S, M>;
  groupBy?: readonly Column<M>[];
  orderBy?: readonly Order<M>[];
  limit?: number;
}
type OneId = { id: string | { eq: string } };

/** One concept's queries, each with what it takes. */
export type DrizzleCalls<S extends Schema, M extends Model> = {
  findMany?: Many<S, M>;
  findFirst?: First<S, M>;
  select?: Select<S, M>;
  $count?: { where?: DrizzleWhere<S, M> };
  insert?: { values: { entity: string } & Data<M> } & IfUpsert<
    M,
    { onConflictDoUpdate?: { target: 'entity'; set: Partial<Data<M>> } }
  >;
} & (M extends VersionedModel
  ? { update?: { set: Partial<Data<M>>; where: DrizzleWhere<S, M> } }
  : unknown) &
  (M extends { delete: true }
    ? { delete?: { where: OneId } }
    : M extends { delete: string }
      ? { delete?: { where: OneId; request: string } }
      : unknown);

/** A query in Drizzle's JSON, typed by the schema. */
export type DrizzleOf<S extends Schema> = { readonly [N in keyof S]?: DrizzleCalls<S, S[N]> };

// What a query answers.

type Asks<A> = A extends object ? A : Record<never, never>;
type Every<M extends Model> = Columns & Body<M>;
type TrueKeys<C> = { [K in keyof C]: C[K] extends true ? K : never }[keyof C];
type FalseKeys<C> = { [K in keyof C]: C[K] extends false ? K : never }[keyof C];
type Picked<M extends Model, C> = [TrueKeys<C>] extends [never]
  ? Omit<Every<M>, Exclude<FalseKeys<C>, 'id'>>
  : { id: string } & Pick<Every<M>, TrueKeys<C> & keyof Every<M>>;
/** The row a relational query gives: its `columns`, and the relations it names in `with`. */
export type DrizzleRow<S extends Schema, M extends Model, A> = (Asks<A> extends {
  columns: infer C;
}
  ? Picked<M, C>
  : Every<M>) &
  RowMarks &
  (Asks<A> extends { with: infer W }
    ? {
        [K in keyof W & keyof Relations<M>]: Relations<M>[K] extends { kind: 'one' }
          ? DrizzleRow<S, Target<S, Relations<M>[K]>, W[K]> | null
          : DrizzleRow<S, Target<S, Relations<M>[K]>, W[K]>[];
      }
    : unknown);

type ColumnValue<M extends Model, K> = K extends keyof Columns
  ? Columns[K]
  : K extends keyof M['fields']
    ? Value<M['fields'][K]> | (M['fields'][K] extends { optional: true } ? null : never)
    : never;
type Cell<M extends Model, F, O> = F extends { count: true }
  ? Num<O>
  : F extends string
    ? ColumnValue<M, F>
    : Num<O> | null;

export type DrizzleAnswer<S extends Schema, M extends Model, Op, A, O> = Op extends 'findMany'
  ? DrizzleRow<S, M, A>[]
  : Op extends 'findFirst'
    ? DrizzleRow<S, M, A> | null
    : Op extends '$count'
      ? Num<O>
      : Op extends 'select'
        ? (A extends { fields: infer F }
            ? { -readonly [K in keyof F]: Cell<M, F[K], O> }
            : DrizzleRow<S, M, unknown>)[]
        : Op extends 'delete'
          ? { id: string }
          : DrizzleRow<S, M, unknown>;

/** What a write answers. An `update` by one id, and an `insert` with nothing to update, add one record. */
export type DrizzleWrote<S extends Schema, M extends Model, Op, A> = Op extends 'update'
  ? A extends { where: infer W }
    ? [keyof W] extends ['id']
      ? W extends OneId
        ? WriteOutcome<DrizzleRow<S, M, unknown>>
        : ManyOutcome
      : ManyOutcome
    : never
  : A extends { onConflictDoUpdate: object }
    ? UpsertOutcome<DrizzleRow<S, M, unknown>>
    : WriteOutcome<DrizzleRow<S, M, unknown>>;

// The same, as it runs.

const FOLDS = ['sum', 'avg', 'min', 'max'];
type Filter = Record<string, unknown>;

/** Each comparison and the one that is true where it is false. */
const OPPOSITE: Readonly<Record<string, string>> = {
  eq: 'ne',
  ne: 'eq',
  lt: 'gte',
  gte: 'lt',
  gt: 'lte',
  lte: 'gt',
  in: 'notIn',
  notIn: 'in',
  like: 'notLike',
  notLike: 'like',
  isNull: 'isNotNull',
  isNotNull: 'isNull',
};
const OURS: Readonly<Record<string, string>> = { ne: 'not', notIn: 'notIn' };

/**
 * `AND`, `OR` and `NOT` as SQL has them. `holds` is false under a `NOT`, which is carried down to the
 * comparisons, because there a missing value makes the comparison and its opposite both not true.
 * An empty filter asks nothing, as in Drizzle, under a `NOT` too: it is left out (`null`).
 */
function joined(
  path: string,
  op: 'AND' | 'OR' | 'NOT',
  v: unknown,
  holds: boolean,
  read: (at: string, x: unknown, holds: boolean) => Filter | null,
): Filter | null {
  if (op === 'NOT') return read(path, v, !holds);
  const parts = list(path, v).map((x, i) => read(`${path}[${i}]`, x, holds));
  return join(parts, (op === 'AND') === holds);
}
function join(parts: readonly (Filter | null)[], every: boolean): Filter | null {
  const said = parts.filter((x) => x !== null);
  if (said.length <= 1) return said[0] ?? null;
  if (every) return all(said);
  // An `or` inside an `or` is laid flat, so that it does not count twice toward `MAX_DEPTH`.
  return {
    OR: said.flatMap((x) =>
      Object.keys(x).length === 1 && Array.isArray(x['OR']) ? (x['OR'] as Filter[]) : [x],
    ),
  };
}

function filterOf(
  schema: Schema,
  m: Model,
  path: string,
  x: unknown,
  holds: boolean,
): Filter | null {
  const parts = Object.entries(object(path, x)).map(([k, v]): Filter | null => {
    const at = `${path}.${k}`;
    if (k === 'AND' || k === 'OR' || k === 'NOT')
      return joined(at, k, v, holds, (p, y, h) => filterOf(schema, m, p, y, h));
    const f = columnOf(m, k);
    if (f) return fieldTest(f, k, at, v, holds);
    const rel = m.relations && Object.hasOwn(m.relations, k) ? m.relations[k] : undefined;
    if (!rel) return fail(at, 'is no field or relation');
    if (typeof v === 'boolean') return { [k]: { [v === holds ? 'some' : 'none']: {} } };
    const inner = filterOf(schema, modelOf(schema, rel.concept) as Model, at, v, true) ?? {};
    return { [k]: { [holds ? 'some' : 'none']: inner } };
  });
  return join(parts, holds);
}

function fieldTest(
  f: Field,
  name: string,
  path: string,
  x: unknown,
  holds: boolean,
): Filter | null {
  const tests = typeof x === 'object' ? Object.entries(object(path, x)) : [['eq', x] as const];
  if (tests.length === 0) fail(path, 'has no test');
  const parts = tests.map(([k, v]): Filter | null => {
    const at = `${path}.${k}`;
    if (k === 'AND' || k === 'OR' || k === 'NOT')
      return joined(at, k, v, holds, (p, y, h) => fieldTest(f, name, p, y, h));
    if (!Object.hasOwn(OPPOSITE, k)) return fail(at, 'is not known');
    if ((k === 'isNull' || k === 'isNotNull') && v !== true) fail(at, 'is not true');
    const op = holds ? k : (OPPOSITE[k] as string);
    const set = f.optional ? { isSet: true } : {};
    switch (op) {
      case 'eq':
        // As it stands, so that `needOf` and `scopeOf` see the entity a read names.
        return typeof v === 'object' ? fail(at, 'is no value') : { [name]: v };
      case 'isNull':
      case 'isNotNull':
        return { [name]: { isSet: op === 'isNotNull' } };
      case 'like':
        return { [name]: likeOf(at, v) };
      case 'notLike':
        return { NOT: { [name]: likeOf(at, v) }, ...(f.optional ? { [name]: set } : {}) };
      case 'ne':
      case 'notIn':
        return { [name]: { [OURS[op] as string]: v, ...set } };
      default:
        return { [name]: { [op]: v } };
    }
  });
  return join(parts, holds);
}

/** A pattern that asks for a start, an end or a part. PrismQL has no other. */
function likeOf(path: string, v: unknown): object {
  const said = /^(%*)([^%_\\]*)(%*)$/s.exec(typeof v === 'string' ? v : fail(path, 'is no text'));
  if (!said) return fail(path, 'may have % at its start and its end only');
  const [, before, middle, after] = said as unknown as [string, string, string, string];
  // `%` alone is all before and nothing after: anything that is set.
  if (middle === '') return before || after ? { isSet: true } : { equals: '' };
  return { [before ? (after ? 'contains' : 'endsWith') : after ? 'startsWith' : 'equals']: middle };
}

function shownOf(schema: Schema, m: Model, path: string, a: Filter): Part {
  const relations: Record<string, Part> = {};
  for (const [k, v] of Object.entries(object(`${path}.with`, a['with'] ?? {}))) {
    const at = `${path}.with.${k}`;
    const rel = m.relations && Object.hasOwn(m.relations, k) ? m.relations[k] : undefined;
    if (!rel) return fail(at, 'is no relation');
    const inner = v === true ? {} : object(at, v, ['columns', 'with']);
    relations[k] = shownOf(schema, modelOf(schema, rel.concept) as Model, at, inner);
  }
  if (a['columns'] === undefined) return { columns: null, relations };
  const named = Object.entries(object(`${path}.columns`, a['columns']));
  for (const [k, v] of named) {
    if (!columnOf(m, k)) fail(`${path}.columns.${k}`, 'is no field');
    if (typeof v !== 'boolean') fail(`${path}.columns.${k}`, 'is no boolean');
  }
  const yes = named.filter(([, v]) => v === true).map(([k]) => k);
  const no = named.map(([k]) => k);
  const every = ['id', 'entity', 'author', 'stamp', ...Object.keys(m.fields)];
  return {
    columns: new Set(yes.length > 0 ? yes : every.filter((k) => !no.includes(k))),
    relations,
  };
}

const same = (v: unknown): unknown => v;

/** Drizzle's JSON as a PrismQL request. What it leaves as it is, `parseRequest` judges. */
export function drizzleRequest(schema: Schema, json: unknown, options: ReadOptions): Asked {
  const [concept, calls] = only('query', json, 'concept');
  const m = modelOf(schema, concept) ?? fail('query', `no concept ${concept}`);
  const [op, takes] = only(`query.${concept}`, calls, 'query');
  const request = (to: string, args: Filter, answer = same): Asked => ({
    request: { op: to, concept, args: { ...present(args), ...options } } as unknown as Request,
    answer,
  });
  const where = (a: Filter): Filter | undefined =>
    a['where'] === undefined ? undefined : (filterOf(schema, m, 'where', a['where'], true) ?? {});
  const args = (...known: string[]): Filter => object(op, takes, known);
  const id = (a: Filter): object => {
    const w = object('where', a['where'], ['id'])['id'];
    return {
      id: text('where.id', typeof w === 'object' ? object('where.id', w, ['eq'])['eq'] : w),
    };
  };
  switch (op) {
    case 'findMany':
    case 'findFirst': {
      const first = op === 'findFirst';
      const a = args('where', 'columns', 'with', 'orderBy', ...(first ? [] : ['limit']));
      const part = shownOf(schema, m, op, a);
      const order = a['orderBy'] === undefined ? undefined : object('orderBy', a['orderBy']);
      return request(
        'findMany',
        {
          where: where(a),
          select: part.columns ? selecting(part.columns) : undefined,
          include: includeOf(part),
          orderBy: order && Object.entries(order).map(([k, v]) => ({ [k]: v })),
          take: first ? 1 : a['limit'],
        },
        (rows) => {
          const shown = partOf(rows, part) as unknown[];
          return first ? (shown[0] ?? null) : shown;
        },
      );
    }
    case 'select':
      return selected(m, args('fields', 'where', 'groupBy', 'orderBy', 'limit'), where, request);
    case '$count':
      return request(
        'aggregate',
        { where: where(args('where')), _count: true },
        (v) => (v as { _count: unknown })._count,
      );
    case 'insert': {
      const a = args('values', 'onConflictDoUpdate');
      if (a['onConflictDoUpdate'] === undefined) return request('create', { data: a['values'] });
      const at = 'onConflictDoUpdate';
      const { target, set } = object(at, a[at], ['target', 'set']);
      if (target !== 'entity') fail(`${at}.target`, 'is not entity');
      const { entity, ...create } = object('values', a['values']);
      return request('upsert', { where: { entity }, create, update: set });
    }
    case 'update': {
      const a = args('set', 'where');
      const w = object('where', a['where']);
      if (isOneId(w)) return request('update', { where: id(a), data: a['set'] });
      return request('updateMany', { where: where(a), data: a['set'] });
    }
    case 'delete': {
      const a = args('where', 'request');
      return request('delete', {
        where: id(a),
        ...(a['request'] !== undefined && { request: a['request'] }),
      });
    }
    default:
      return fail(`query.${concept}`, `no query ${op}`);
  }
}

/** Whether a filter is one id and nothing else. */
const isOneId = (w: Filter): boolean => {
  const [[k, v] = [], ...more] = Object.entries(w);
  if (k !== 'id' || more.length > 0) return false;
  return typeof v !== 'object' || (v !== null && Object.keys(v).join() === 'eq');
};

const selecting = (columns: Iterable<string>): object =>
  Object.fromEntries(['id', ...columns].map((c) => [c, true]));

/** `select`, as rows of the names it gives: a read of the records, or a fold over them. */
function selected(
  m: Model,
  a: Filter,
  where: (a: Filter) => Filter | undefined,
  request: (op: string, args: Filter, answer?: (v: unknown) => unknown) => Asked,
): Asked {
  const fields = a['fields'] === undefined ? null : Object.entries(object('fields', a['fields']));
  if (fields?.length === 0) fail('fields', 'names nothing');
  const plain = new Map<string, string>();
  const folds = new Map<string, [fold: string, field: string | null]>();
  for (const [name, v] of fields ?? []) {
    const at = `fields.${name}`;
    if (typeof v === 'string') {
      if (!columnOf(m, v)) fail(at, `${v} is no field`);
      plain.set(name, v);
      continue;
    }
    const [fold, of] = only(at, v, 'fold');
    if (fold === 'count' && of === true) folds.set(name, ['_count', null]);
    else if (FOLDS.includes(fold)) folds.set(name, [`_${fold}`, text(at, of)]);
    else fail(at, `${fold} is not read here`);
  }
  const by = a['groupBy'] === undefined ? null : list('groupBy', a['groupBy']);
  if (folds.size === 0 && !by)
    return request(
      'findMany',
      {
        where: where(a),
        select: fields ? selecting(plain.values()) : undefined,
        orderBy: a['orderBy'],
        take: a['limit'],
      },
      (rows) =>
        fields
          ? (rows as Filter[]).map((r) =>
              Object.fromEntries([...plain].map(([name, c]) => [name, r[c] ?? null])),
            )
          : partOf(rows, WHOLE),
    );
  for (const k of ['orderBy', 'limit'])
    if (a[k] !== undefined) fail(k, 'is not read over groups or folds; sort the answer');
  for (const [name, c] of plain)
    if (!by?.includes(c)) fail(`fields.${name}`, `${c} is in neither groupBy nor a fold`);
  if (!fields) return fail('groupBy', 'needs the fields to show');
  const asked: Record<string, true | Record<string, true>> = {};
  for (const [fold, field] of folds.values())
    asked[fold] = field === null ? true : { ...(asked[fold] as object), [field]: true };
  if (folds.size === 0) asked['_count'] = true;
  type Group = Filter & { by?: Filter };
  const row = (g: Group): Filter =>
    Object.fromEntries(
      fields.map(([name]) => {
        const fold = folds.get(name);
        if (!fold) return [name, g.by?.[plain.get(name) as string] ?? null];
        const [f, field] = fold;
        return [name, field === null ? g[f] : (g[f] as Filter)[field]];
      }),
    );
  return by
    ? request('groupBy', { where: where(a), by, ...asked }, (v) => (v as Group[]).map(row))
    : request('aggregate', { where: where(a), ...asked }, (v) => [row(v as Group)]);
}
