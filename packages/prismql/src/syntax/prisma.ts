/**
 * Prisma's calls as JSON: `{ reading: { findMany: { … } } }`. PrismQL's own operations are Prisma's
 * already. What is added here is the rest of what Prisma lets one write for the same questions:
 * `findFirst` and `count`, `null`, `is` and `isNot`, a filter straight on a relation of kind `one`, and a
 * `select` inside a relation.
 *
 * @module
 */

import type {
  AggregateOf,
  Aggregated,
  Body,
  Column,
  Columns,
  Data,
  IfUpsert,
  Num,
  Marks as RowMarks,
  OrderedTests,
  Relations,
  Target,
  UniqueWhere,
  UpsertOf,
  Value,
} from '../client.ts';
import { fail, list, object } from '../guard.ts';
import { columnOf, type ReadOptions, type Request, type Scalar } from '../request.ts';
import { modelOf, type Model, type Relation, type Schema, type VersionedModel } from '../schema.ts';
import { includeOf, partOf, present, type Asked, type Part } from './shape.ts';

type TestOf<V, Null> =
  | V
  | Null
  | ({
      equals?: V | Null;
      not?: V | Null;
      in?: readonly V[];
      notIn?: readonly V[];
      isSet?: boolean;
    } & OrderedTests<V>);

type NullOf<F> = F extends { optional: true } ? null : never;

/** A filter in Prisma's JSON, typed by the schema. */
export type PrismaWhere<S extends Schema, M extends Model> = {
  AND?: PrismaWhere<S, M> | readonly PrismaWhere<S, M>[];
  OR?: readonly PrismaWhere<S, M>[];
  NOT?: PrismaWhere<S, M> | readonly PrismaWhere<S, M>[];
} & { [K in keyof Columns]?: TestOf<Columns[K], never> } & {
  [K in keyof M['fields']]?: TestOf<Value<M['fields'][K]>, NullOf<M['fields'][K]>>;
} & {
  [K in keyof Relations<M>]?: Relations<M>[K] extends { kind: 'one' }
    ? | null
      | { [Q in 'is' | 'isNot']?: PrismaWhere<S, Target<S, Relations<M>[K]>> | null }
      | { [Q in 'some' | 'none' | 'every']?: PrismaWhere<S, Target<S, Relations<M>[K]>> }
      | PrismaWhere<S, Target<S, Relations<M>[K]>>
    : { [Q in 'some' | 'none' | 'every']?: PrismaWhere<S, Target<S, Relations<M>[K]>> };
};

type Nested<S extends Schema, M extends Model> = {
  [K in keyof Relations<M>]?: true | PrismaPart<S, Target<S, Relations<M>[K]>>;
};
/** What a row, or a related row, is asked to show. */
export interface PrismaPart<S extends Schema, M extends Model> {
  select?: { [K in Column<M>]?: true } & Nested<S, M>;
  include?: Nested<S, M>;
}

type Order<M extends Model> = { [K in Column<M>]?: 'asc' | 'desc' };
interface First<S extends Schema, M extends Model> extends ReadOptions, PrismaPart<S, M> {
  where?: PrismaWhere<S, M>;
  orderBy?: Order<M> | readonly Order<M>[];
}
interface Many<S extends Schema, M extends Model> extends First<S, M> {
  take?: number;
}
type Folds<S extends Schema, M extends Model> = Omit<AggregateOf<S, M>, 'where'> & {
  where?: PrismaWhere<S, M>;
};

/** One concept's operations, each with what it takes. */
export type PrismaCalls<S extends Schema, M extends Model> = {
  findMany?: Many<S, M>;
  findFirst?: First<S, M>;
  findUnique?: { where: UniqueWhere<M>; asHeld?: boolean };
  count?: ReadOptions & { where?: PrismaWhere<S, M> };
  aggregate?: Folds<S, M>;
  groupBy?: Folds<S, M> & { by: readonly Column<M>[] };
  create?: { data: { entity: string } & Data<M> };
} & (M extends VersionedModel
  ? {
      update?: {
        where: { id: string; alsoReplaces?: readonly string[] };
        data: Partial<Data<M>>;
      };
      /** `asHeld: true` goes here or in the options beside the query. */
      updateMany?: { where?: PrismaWhere<S, M>; data: Partial<Data<M>>; asHeld?: true };
    }
  : unknown) &
  IfUpsert<M, { upsert?: UpsertOf<M> }> &
  (M extends { delete: true }
    ? { delete?: { where: { id: string } } }
    : M extends { delete: string }
      ? { delete?: { where: { id: string }; request: string } }
      : unknown);

/** Prisma's JSON: one concept, one operation, its arguments. */
export type PrismaOf<S extends Schema> = { readonly [N in keyof S]?: PrismaCalls<S, S[N]> };

type Ones<A> = A extends object ? A : Record<never, never>;
type NestedRows<S extends Schema, M extends Model, I> = {
  [K in keyof I & keyof Relations<M>]: Relations<M>[K] extends { kind: 'one' }
    ? PrismaRow<S, Target<S, Relations<M>[K]>, I[K]> | null
    : PrismaRow<S, Target<S, Relations<M>[K]>, I[K]>[];
};
type Every<M extends Model> = Columns & Body<M>;
/** The row a call gives: every column, or those of its `select`, and the relations it names. */
export type PrismaRow<S extends Schema, M extends Model, A> = (Ones<A> extends { select: infer P }
  ? { id: string } & Pick<Every<M>, keyof P & keyof Every<M>> & NestedRows<S, M, P>
  : Every<M>) &
  RowMarks &
  (Ones<A> extends { include: infer I } ? NestedRows<S, M, I> : unknown);

/** What an operation answers. `O` holds the options given beside it. */
export type PrismaAnswer<S extends Schema, M extends Model, Op, A, O> = Op extends 'findMany'
  ? PrismaRow<S, M, A>[]
  : Op extends 'findFirst'
    ? PrismaRow<S, M, A> | null
    : Op extends 'findUnique'
      ? PrismaRow<S, M, unknown> | null
      : Op extends 'count'
        ? Num<A & O>
        : Op extends 'aggregate'
          ? Aggregated<A, O>
          : Op extends 'groupBy'
            ? ({ by: Record<string, Scalar | null> } & Aggregated<A, O>)[]
            : Op extends 'delete'
              ? { id: string }
              : PrismaRow<S, M, unknown>;

/** The one key of an object and what it holds. */
export function only(path: string, x: unknown, what: string): [string, unknown] {
  const all = Object.entries(object(path, x));
  return all.length === 1 ? (all[0] as [string, unknown]) : fail(path, `names one ${what}`);
}

const RELATED = ['some', 'none', 'every', 'is', 'isNot'];

function whereOf(schema: Schema, m: Model, path: string, x: unknown): Record<string, unknown> {
  const each = (at: string, v: unknown): Record<string, unknown>[] =>
    (Array.isArray(v) ? v : [v]).map((e, i) => whereOf(schema, m, `${at}[${i}]`, e));
  return Object.fromEntries(
    Object.entries(object(path, x)).map(([k, v]) => {
      const at = `${path}.${k}`;
      if (k === 'AND') return [k, each(at, v)];
      if (k === 'OR') return [k, each(at, list(at, v))];
      // Prisma: none of a list may hold.
      if (k === 'NOT')
        return [k, Array.isArray(v) ? { OR: each(at, v) } : whereOf(schema, m, at, v)];
      if (columnOf(m, k)) return [k, testOf(at, v)];
      const rel = m.relations && Object.hasOwn(m.relations, k) ? m.relations[k] : undefined;
      if (!rel) return fail(at, 'is no field or relation');
      return [k, relatedOf(schema, rel, at, v)];
    }),
  );
}

/** `null` asks whether an optional field has a value. */
function testOf(path: string, v: unknown): unknown {
  if (v === null) return { isSet: false };
  if (typeof v !== 'object') return v;
  const t = object(path, v);
  const out: Record<string, unknown> = { ...t };
  for (const [k, set] of [
    ['equals', false],
    ['not', true],
  ] as const) {
    if (t[k] !== null || !Object.hasOwn(t, k)) continue;
    delete out[k];
    if (Object.hasOwn(out, 'isSet') && out['isSet'] !== set)
      fail(path, 'asks for a value and for none');
    out['isSet'] = set;
  }
  return out;
}

function relatedOf(schema: Schema, rel: Relation, path: string, v: unknown): unknown {
  const target = modelOf(schema, rel.concept) as Model;
  const inner = (at: string, w: unknown): unknown => whereOf(schema, target, at, w);
  if (rel.kind === 'one') {
    if (v === null) return { none: {} };
    const keys = Object.keys(object(path, v));
    if (keys.length === 0 || !keys.every((k) => RELATED.includes(k)))
      return { some: inner(path, v) };
  }
  const out: Record<string, unknown> = {};
  const put = (k: string, w: unknown): void => {
    if (Object.hasOwn(out, k)) fail(path, `gives ${k} twice`);
    out[k] = w;
  };
  for (const [k, w] of Object.entries(
    object(path, v, rel.kind === 'one' ? RELATED : RELATED.slice(0, 3)),
  )) {
    const at = `${path}.${k}`;
    if (k === 'is') put(w === null ? 'none' : 'some', w === null ? {} : inner(at, w));
    else if (k === 'isNot') put(w === null ? 'some' : 'none', w === null ? {} : inner(at, w));
    else put(k, inner(at, w));
  }
  return out;
}

/** What `select` and `include` ask a row to show. */
function shownOf(schema: Schema, m: Model, path: string, a: Record<string, unknown>): Part {
  const relations: Record<string, Part> = {};
  const nested = (at: string, k: string, v: unknown): void => {
    const rel = m.relations && Object.hasOwn(m.relations, k) ? m.relations[k] : undefined;
    if (!rel) return fail(at, 'is no field or relation');
    if (Object.hasOwn(relations, k)) fail(at, 'is asked for twice');
    const target = modelOf(schema, rel.concept) as Model;
    relations[k] = shownOf(
      schema,
      target,
      at,
      v === true ? {} : object(at, v, ['select', 'include']),
    );
  };
  for (const [k, v] of Object.entries(object(`${path}.include`, a['include'] ?? {})))
    nested(`${path}.include.${k}`, k, v);
  if (a['select'] === undefined) return { columns: null, relations };
  const columns = new Set<string>();
  for (const [k, v] of Object.entries(object(`${path}.select`, a['select']))) {
    const at = `${path}.select.${k}`;
    if (!columnOf(m, k)) nested(at, k, v);
    else if (v === true) columns.add(k);
    else fail(at, 'is not true');
  }
  return { columns, relations };
}

const same = (v: unknown): unknown => v;

/** Prisma's JSON as a PrismQL request. What it leaves as it is, `parseRequest` judges. */
export function prismaRequest(schema: Schema, json: unknown, options: ReadOptions): Asked {
  const [concept, calls] = only('query', json, 'concept');
  const m = modelOf(schema, concept) ?? fail('query', `no concept ${concept}`);
  const [op, takes] = only(`query.${concept}`, calls, 'operation');
  const a = object('args', takes);
  const request = (to: string, args: Record<string, unknown>, answer = same): Asked => ({
    request: { op: to, concept, args: { ...present(args), ...options } } as unknown as Request,
    answer,
  });
  const filter = (): unknown =>
    a['where'] === undefined ? undefined : whereOf(schema, m, 'args.where', a['where']);
  switch (op) {
    case 'findMany':
    case 'findFirst': {
      const { orderBy, select: _s, include: _i, ...rest } = a;
      if (op === 'findFirst' && a['take'] !== undefined) fail('args.take', 'is not known');
      const part = shownOf(schema, m, 'args', a);
      return request(
        'findMany',
        {
          ...rest,
          where: filter(),
          select: part.columns
            ? Object.fromEntries(['id', ...part.columns].map((c) => [c, true]))
            : undefined,
          include: includeOf(part),
          orderBy: orderBy === undefined || Array.isArray(orderBy) ? orderBy : [orderBy],
          ...(op === 'findFirst' ? { take: 1 } : {}),
        },
        (rows) => {
          const shown = partOf(rows, part) as unknown[];
          return op === 'findMany' ? shown : (shown[0] ?? null);
        },
      );
    }
    case 'count': {
      if (Object.hasOwn(a, '_count')) fail('args._count', 'is not known');
      return request(
        'aggregate',
        { ...a, where: filter(), _count: true },
        (v) => (v as { _count: unknown })._count,
      );
    }
    case 'aggregate':
    case 'groupBy':
    case 'updateMany':
      return request(op, { ...a, where: filter() });
    default:
      return request(op, a);
  }
}
