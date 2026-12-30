/**
 * Requests as typed JSON. `parseRequest` is closed: an unknown key, operator or operation is
 * refused by name, on the asking side and again on the answering side, so both read one language.
 * Nothing in a request is code and `include` is bounded, so every request ends.
 *
 * @module
 */

import { fail, list, object, text, type Obj } from './guard.ts';
import {
  canUpsert,
  isVersioned,
  modelOf,
  valueRefusal,
  type Field,
  type Model,
  type Schema,
} from './schema.ts';

export { RequestError } from './guard.ts';

/** A value that a field or column can hold. */
export type Scalar = string | number | boolean;

/** A test on one field or column. Every key given must hold. */
export interface Test {
  readonly equals?: Scalar;
  readonly not?: Scalar;
  readonly in?: readonly Scalar[];
  readonly notIn?: readonly Scalar[];
  readonly lt?: number | string;
  readonly lte?: number | string;
  readonly gt?: number | string;
  readonly gte?: number | string;
  readonly contains?: string;
  readonly startsWith?: string;
  readonly endsWith?: string;
  /** Whether an optional field has a value. */
  readonly isSet?: boolean;
}

/** A filter: field tests, relation tests, and AND, OR and NOT of filters. */
export interface Where {
  readonly AND?: readonly Where[];
  readonly OR?: readonly Where[];
  readonly NOT?: Where;
  readonly [name: string]: unknown;
}

/** A test on a relation. `some` asks for a record; `none` and `every` ask for an absence. */
export interface RelationTest {
  readonly some?: Where;
  readonly none?: Where;
  readonly every?: Where;
}

/** The related rows a read brings along. */
export type Include = { readonly [relation: string]: true | { readonly include?: Include } };

/** How a read is answered, common to every read. */
export interface ReadOptions {
  /** Records stamped at or before this time only. */
  readonly asOf?: number;
  /** `live` (the default) hides replaced and ended records; `all` returns them with their marks. */
  readonly versions?: 'live' | 'all';
  /** Answer over the cut of the close of this name. */
  readonly under?: string;
  /** Answer from what this device holds now, marked as such, and wait for nothing. */
  readonly asHeld?: boolean;
}

/** What `findMany` takes. */
export interface FindManyArgs extends ReadOptions {
  readonly where?: Where;
  readonly select?: Readonly<Record<string, true>>;
  readonly include?: Include;
  readonly orderBy?: readonly Readonly<Record<string, 'asc' | 'desc'>>[];
  readonly take?: number;
}
/** What `findUnique` takes. */
export interface FindUniqueArgs {
  /** `{ id }`, or one declared unique field. */
  readonly where: Readonly<Record<string, Scalar>>;
  readonly asHeld?: boolean;
}
/** What `aggregate` takes. */
export interface AggregateArgs extends ReadOptions {
  readonly where?: Where;
  readonly _count?: true;
  readonly _sum?: Readonly<Record<string, true>>;
  readonly _avg?: Readonly<Record<string, true>>;
  readonly _min?: Readonly<Record<string, true>>;
  readonly _max?: Readonly<Record<string, true>>;
}
/** What `groupBy` takes: an aggregate, and the columns to group by. */
export interface GroupByArgs extends AggregateArgs {
  readonly by: readonly string[];
}
/** What `create` takes: the entity, and the record's fields. */
export interface CreateArgs {
  readonly data: Readonly<Record<string, unknown>> & { readonly entity: string };
}
/** What `update` takes. It adds a record that replaces the one named. */
export interface UpdateArgs {
  /** The record replaced, and any siblings the same change settles. */
  readonly where: { readonly id: string; readonly alsoReplaces?: readonly string[] };
  readonly data: Readonly<Record<string, unknown>>;
}
/** What `updateMany` takes. It adds a new version of each current one that matches. */
export interface UpdateManyArgs {
  readonly where?: Where;
  readonly data: Readonly<Record<string, unknown>>;
  /** Always `true`: it acts on what this device holds now, which may not be all there is. */
  readonly asHeld: true;
}
/** What `upsert` takes. It adds a new version of the entity's current one, or its first. */
export interface UpsertArgs {
  readonly where: { readonly entity: string };
  readonly create: Readonly<Record<string, unknown>>;
  readonly update: Readonly<Record<string, unknown>>;
}
/** What `delete` takes. It adds a record that ends the one named. */
export interface DeleteArgs {
  readonly where: { readonly id: string };
  /** The id of the request it answers, for a concept whose `delete` names one. */
  readonly request?: string;
}

/** One operation on one concept, as JSON. */
export type Request =
  | { readonly op: 'findMany'; readonly concept: string; readonly args: FindManyArgs }
  | { readonly op: 'findUnique'; readonly concept: string; readonly args: FindUniqueArgs }
  | { readonly op: 'aggregate'; readonly concept: string; readonly args: AggregateArgs }
  | { readonly op: 'groupBy'; readonly concept: string; readonly args: GroupByArgs }
  | { readonly op: 'create'; readonly concept: string; readonly args: CreateArgs }
  | { readonly op: 'update'; readonly concept: string; readonly args: UpdateArgs }
  | { readonly op: 'updateMany'; readonly concept: string; readonly args: UpdateManyArgs }
  | { readonly op: 'upsert'; readonly concept: string; readonly args: UpsertArgs }
  | { readonly op: 'delete'; readonly concept: string; readonly args: DeleteArgs };

/** The name of an operation. */
export type Op = Request['op'];
/** Every operation's name. */
export const OPS: readonly Op[] = [
  'findMany',
  'findUnique',
  'aggregate',
  'groupBy',
  'create',
  'update',
  'updateMany',
  'upsert',
  'delete',
];
/** A request that only reads. */
export type ReadRequest = Extract<
  Request,
  { op: 'findMany' | 'findUnique' | 'aggregate' | 'groupBy' }
>;

/** What `asks` says of a request for every record about its entity, up to the time it was made. */
export const EVERYTHING = 'everything';
/** The same in the request's refs, where a record's id would stand. It is no id, and stays readable once the request is closed. */
export const ALL = '*';

/** How deep relations nest in one request. */
export const MAX_DEPTH = 4;

/** Prisma's operations PrismQL leaves out, and why. */
const LEFT_OUT: Readonly<Record<string, string>> = {
  deleteMany: 'deleteMany decides from a changing set; read the ids, then delete each',
  findFirst: 'findFirst is findMany with orderBy and take: 1',
  count: 'count is aggregate with _count',
};

/** Row columns a filter or an order may name, beside the concept's fields. */
export const SCALAR_COLUMNS: Readonly<Record<string, Field>> = {
  id: { type: 'string' },
  entity: { type: 'string' },
  author: { type: 'string' },
  stamp: { type: 'number' },
};
/** The field or column a filter or an order names. */
export const columnOf = (m: Model, name: string): Field | undefined =>
  Object.hasOwn(SCALAR_COLUMNS, name)
    ? SCALAR_COLUMNS[name]
    : Object.hasOwn(m.fields, name)
      ? m.fields[name]
      : undefined;

const EVERY_TEST = ['equals', 'not', 'in', 'notIn', 'isSet'];
const ORDER_TESTS = ['lt', 'lte', 'gt', 'gte'];
const TEXT_TESTS = ['contains', 'startsWith', 'endsWith'];
/** The tests a field of this type takes. */
export const testsOf = (type: Field['type']): readonly string[] => [
  ...EVERY_TEST,
  ...(type === 'boolean' ? [] : ORDER_TESTS),
  ...(type === 'string' ? TEXT_TESTS : []),
];

function parseTest(path: string, f: Field, x: unknown): void {
  const typed = (p: string, v: unknown): void => {
    // A filter may name a value outside the field's range; only its type must fit.
    const why = valueRefusal({ type: f.type }, v);
    if (why) fail(p, why);
  };
  if (typeof x !== 'object' || x === null) return typed(path, x);
  const t = object(path, x, testsOf(f.type));
  if (Object.keys(t).length === 0) fail(path, 'has no test');
  for (const [k, v] of Object.entries(t)) {
    if (k === 'in' || k === 'notIn')
      list(`${path}.${k}`, v).forEach((e, i) => typed(`${path}.${k}[${i}]`, e));
    else if (k === 'isSet') {
      if (typeof v !== 'boolean') fail(`${path}.isSet`, 'is no boolean');
    } else typed(`${path}.${k}`, v);
  }
}

function parseWhere(schema: Schema, m: Model, path: string, x: unknown, depth: number): void {
  if (depth > MAX_DEPTH) fail(path, `nests deeper than ${MAX_DEPTH}`);
  const w = object(path, x);
  for (const [k, v] of Object.entries(w)) {
    const at = `${path}.${k}`;
    if (k === 'AND' || k === 'OR') {
      list(at, v).forEach((e, i) => parseWhere(schema, m, `${at}[${i}]`, e, depth + 1));
      continue;
    }
    if (k === 'NOT') {
      parseWhere(schema, m, at, v, depth + 1);
      continue;
    }
    const f = columnOf(m, k);
    if (f) {
      parseTest(at, f, v);
      continue;
    }
    const target = relationTarget(schema, m, k) ?? fail(at, 'is no field or relation');
    const t = object(at, v, ['some', 'none', 'every']);
    if (Object.keys(t).length === 0) fail(at, 'has no test');
    for (const [q, inner] of Object.entries(t))
      parseWhere(schema, target, `${at}.${q}`, inner, depth + 1);
  }
}

/** The model a relation leads to. */
export const relationTarget = (schema: Schema, m: Model, name: string): Model | undefined => {
  const r = m.relations && Object.hasOwn(m.relations, name) ? m.relations[name] : undefined;
  return r && modelOf(schema, r.concept);
};

function parseInclude(schema: Schema, m: Model, path: string, x: unknown, depth: number): void {
  if (depth > MAX_DEPTH) fail(path, `nests deeper than ${MAX_DEPTH}`);
  for (const [k, v] of Object.entries(object(path, x))) {
    const target = relationTarget(schema, m, k) ?? fail(`${path}.${k}`, 'is no relation');
    if (v === true) continue;
    const inner = object(`${path}.${k}`, v, ['include']);
    if (inner['include'] !== undefined)
      parseInclude(schema, target, `${path}.${k}.include`, inner['include'], depth + 1);
  }
}

const READ_KEYS = ['asOf', 'versions', 'under', 'asHeld'];
function parseReadOptions(path: string, a: Obj): void {
  if (a['asOf'] !== undefined && !Number.isSafeInteger(a['asOf']))
    fail(`${path}.asOf`, 'is no whole number');
  if (a['versions'] !== undefined && a['versions'] !== 'live' && a['versions'] !== 'all')
    fail(`${path}.versions`, "is neither 'live' nor 'all'");
  if (a['under'] !== undefined) text(`${path}.under`, a['under']);
  if (a['asHeld'] !== undefined && typeof a['asHeld'] !== 'boolean')
    fail(`${path}.asHeld`, 'is no boolean');
  if (a['under'] !== undefined && a['asHeld'])
    fail(`${path}.asHeld`, 'waits for nothing, and under waits for a close; give one of them');
}

function parseTrueMap(path: string, x: unknown, ok: (name: string) => boolean, what: string): void {
  const names = Object.entries(object(path, x));
  if (names.length === 0) fail(path, 'names nothing');
  for (const [k, v] of names) {
    if (!ok(k)) fail(`${path}.${k}`, `is no ${what}`);
    if (v !== true) fail(`${path}.${k}`, 'is not true');
  }
}

const AGGREGATES = ['_count', '_sum', '_avg', '_min', '_max'];
function parseAggregates(m: Model, path: string, a: Obj): void {
  if (!AGGREGATES.some((k) => a[k] !== undefined))
    fail(path, `asks for none of ${AGGREGATES.join(', ')}`);
  if (a['_count'] !== undefined && a['_count'] !== true) fail(`${path}._count`, 'is not true');
  for (const k of AGGREGATES.slice(1))
    if (a[k] !== undefined)
      parseTrueMap(
        `${path}.${k}`,
        a[k],
        (n) => Object.hasOwn(m.fields, n) && m.fields[n]?.type === 'number',
        'number field',
      );
}

/** Reads a request, or throws a `RequestError` that names what is not in the language. */
export function parseRequest(schema: Schema, x: unknown): Request {
  const r = object('request', x, ['op', 'concept', 'args']);
  const op = text('request.op', r['op']) as Op;
  if (!OPS.includes(op))
    fail(
      'request.op',
      Object.hasOwn(LEFT_OUT, op) ? (LEFT_OUT[op] as string) : `no operation ${op}`,
    );
  const concept = text('request.concept', r['concept']);
  const m = modelOf(schema, concept) ?? fail('request.concept', `no concept ${concept}`);
  const p = 'args';
  switch (op) {
    case 'findMany': {
      const a = object(p, r['args'] === undefined ? {} : r['args'], [
        'where',
        'select',
        'include',
        'orderBy',
        'take',
        ...READ_KEYS,
      ]);
      parseReadOptions(p, a);
      if (a['where'] !== undefined) parseWhere(schema, m, `${p}.where`, a['where'], 1);
      if (a['include'] !== undefined) parseInclude(schema, m, `${p}.include`, a['include'], 1);
      if (a['select'] !== undefined)
        parseTrueMap(`${p}.select`, a['select'], (n) => columnOf(m, n) !== undefined, 'field');
      if (a['orderBy'] !== undefined)
        list(`${p}.orderBy`, a['orderBy']).forEach((e, i) => {
          const at = `${p}.orderBy[${i}]`;
          const keys = Object.entries(object(at, e));
          if (keys.length !== 1) fail(at, 'names one field');
          for (const [k, v] of keys) {
            if (!columnOf(m, k)) fail(`${at}.${k}`, 'is no field');
            if (v !== 'asc' && v !== 'desc') fail(`${at}.${k}`, "is neither 'asc' nor 'desc'");
          }
        });
      if (
        a['take'] !== undefined &&
        !(Number.isSafeInteger(a['take']) && (a['take'] as number) > 0)
      )
        fail(`${p}.take`, 'is no whole number above zero');
      break;
    }
    case 'findUnique': {
      const a = object(p, r['args'], ['where', 'asHeld']);
      if (a['asHeld'] !== undefined && typeof a['asHeld'] !== 'boolean')
        fail(`${p}.asHeld`, 'is no boolean');
      const w = Object.entries(object(`${p}.where`, a['where']));
      if (w.length !== 1) fail(`${p}.where`, 'names the id or one unique field');
      const [k, v] = w[0] as [string, unknown];
      if (k !== 'id' && !m.unique?.includes(k)) fail(`${p}.where.${k}`, 'is not declared unique');
      const why = valueRefusal({ type: (columnOf(m, k) as Field).type }, v);
      if (why) fail(`${p}.where.${k}`, why);
      break;
    }
    case 'aggregate':
    case 'groupBy': {
      const a = object(p, r['args'], [
        'where',
        ...AGGREGATES,
        ...READ_KEYS,
        ...(op === 'groupBy' ? ['by'] : []),
      ]);
      parseReadOptions(p, a);
      parseAggregates(m, p, a);
      if (a['where'] !== undefined) parseWhere(schema, m, `${p}.where`, a['where'], 1);
      if (op === 'groupBy') {
        const by = list(`${p}.by`, a['by']);
        if (by.length === 0) fail(`${p}.by`, 'names nothing');
        by.forEach((k, i) => {
          if (typeof k !== 'string' || !columnOf(m, k)) fail(`${p}.by[${i}]`, 'is no field');
        });
        if (new Set(by).size !== by.length) fail(`${p}.by`, 'names a field twice');
      }
      break;
    }
    case 'create': {
      const a = object(p, r['args'], ['data']);
      const data = object(`${p}.data`, a['data']);
      text(`${p}.data.entity`, data['entity']);
      if (m.asks) parseAsks(`${p}.data.asks`, data['asks']);
      parseData(m, `${p}.data`, data, m.asks ? ['entity', 'asks'] : ['entity']);
      break;
    }
    case 'update': {
      if (!isVersioned(m)) fail('request.op', noVersions(concept));
      const a = object(p, r['args'], ['where', 'data']);
      const w = object(`${p}.where`, a['where'], ['id', 'alsoReplaces']);
      text(`${p}.where.id`, w['id']);
      if (w['alsoReplaces'] !== undefined)
        list(`${p}.where.alsoReplaces`, w['alsoReplaces']).forEach((e, i) =>
          text(`${p}.where.alsoReplaces[${i}]`, e),
        );
      parseChange(m, `${p}.data`, a['data']);
      break;
    }
    case 'updateMany': {
      if (!isVersioned(m)) fail('request.op', noVersions(concept));
      const a = object(p, r['args'], ['where', 'data', 'asHeld']);
      if (a['asHeld'] !== true)
        fail(`${p}.asHeld`, 'is not true: updateMany acts on what this device holds now');
      if (a['where'] !== undefined) parseWhere(schema, m, `${p}.where`, a['where'], 1);
      parseChange(m, `${p}.data`, a['data']);
      break;
    }
    case 'upsert': {
      if (!isVersioned(m)) fail('request.op', noVersions(concept));
      if (!canUpsert(m))
        fail(
          'request.op',
          `${concept} has a unique field, which a commitment settles; create it, then update`,
        );
      const a = object(p, r['args'], ['where', 'create', 'update']);
      text(`${p}.where.entity`, object(`${p}.where`, a['where'], ['entity'])['entity']);
      parseData(m, `${p}.create`, object(`${p}.create`, a['create']), []);
      parseChange(m, `${p}.update`, a['update']);
      break;
    }
    case 'delete': {
      if (!m.delete) fail('request.op', `${concept} records are not ended`);
      const asked = typeof m.delete === 'string';
      const a = object(p, r['args'], asked ? ['where', 'request'] : ['where']);
      text(`${p}.where.id`, object(`${p}.where`, a['where'], ['id'])['id']);
      if (asked && a['request'] === undefined)
        fail(`${p}.request`, `names the ${String(m.delete)} it answers, by its id`);
      if (asked) text(`${p}.request`, a['request']);
      break;
    }
  }
  return { op, concept, args: (r['args'] ?? {}) as never } as Request;
}

const noVersions = (concept: string): string =>
  `${concept} has no versions, so its records are not replaced: its archetype is not versioned`;

function parseChange(m: Model, path: string, x: unknown): void {
  const data = object(path, x);
  if (Object.keys(data).length === 0) fail(path, 'changes nothing');
  parseData(m, path, data, []);
}

/** What a request asks for: `'everything'`, or the ids of records, each once. */
function parseAsks(path: string, v: unknown): void {
  if (v === EVERYTHING) return;
  if (!Array.isArray(v) || v.length === 0)
    fail(path, `lists the records asked for by their ids, or is '${EVERYTHING}'`);
  const ids = v as unknown[];
  ids.forEach((id, i) => {
    text(`${path}[${i}]`, id);
    if (id === ALL) fail(`${path}[${i}]`, `is no id: say '${EVERYTHING}'`);
  });
  if (new Set(ids).size !== ids.length) fail(path, 'names a record twice');
}

/** `data`: fields, and `{ connect: { id } }` for a relation this concept's record names. */
function parseData(m: Model, path: string, data: Obj, also: readonly string[]): void {
  for (const [k, v] of Object.entries(data)) {
    if (also.includes(k)) continue;
    const f = Object.hasOwn(m.fields, k) ? m.fields[k] : undefined;
    if (f) {
      const why = valueRefusal(f, v);
      if (why) fail(`${path}.${k}`, why);
      continue;
    }
    const r = m.relations && Object.hasOwn(m.relations, k) ? m.relations[k] : undefined;
    if (r?.kind !== 'one') fail(`${path}.${k}`, 'is no field or relation this record names');
    const c = object(`${path}.${k}`, v, ['connect']);
    text(`${path}.${k}.connect.id`, object(`${path}.${k}.connect`, c['connect'], ['id'])['id']);
  }
}
