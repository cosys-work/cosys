/**
 * Prisma's calls as JSON: `{ reading: { findMany: { … } } }`. PrismQL's own operations are Prisma's
 * already. What is added here is the rest of what Prisma lets one write for the same questions:
 * `findFirst` and `count`, `null`, `is` and `isNot`, a filter straight on a relation of kind `one`, and a
 * `select` inside a relation.
 *
 * @module
 */
import { fail, list, object } from '../guard.js';
import { columnOf } from '../request.js';
import { modelOf } from '../schema.js';
import { includeOf, partOf, present } from './shape.js';
/** The one key of an object and what it holds. */
export function only(path, x, what) {
    const all = Object.entries(object(path, x));
    return all.length === 1 ? all[0] : fail(path, `names one ${what}`);
}
const RELATED = ['some', 'none', 'every', 'is', 'isNot'];
function whereOf(schema, m, path, x) {
    const each = (at, v) => (Array.isArray(v) ? v : [v]).map((e, i) => whereOf(schema, m, `${at}[${i}]`, e));
    return Object.fromEntries(Object.entries(object(path, x)).map(([k, v]) => {
        const at = `${path}.${k}`;
        if (k === 'AND')
            return [k, each(at, v)];
        if (k === 'OR')
            return [k, each(at, list(at, v))];
        // Prisma: none of a list may hold.
        if (k === 'NOT')
            return [k, Array.isArray(v) ? { OR: each(at, v) } : whereOf(schema, m, at, v)];
        if (columnOf(m, k))
            return [k, testOf(at, v)];
        const rel = m.relations && Object.hasOwn(m.relations, k) ? m.relations[k] : undefined;
        if (!rel)
            return fail(at, 'is no field or relation');
        return [k, relatedOf(schema, rel, at, v)];
    }));
}
/** `null` asks whether an optional field has a value. */
function testOf(path, v) {
    if (v === null)
        return { isSet: false };
    if (typeof v !== 'object')
        return v;
    const t = object(path, v);
    const out = { ...t };
    for (const [k, set] of [
        ['equals', false],
        ['not', true],
    ]) {
        if (t[k] !== null || !Object.hasOwn(t, k))
            continue;
        delete out[k];
        if (Object.hasOwn(out, 'isSet') && out['isSet'] !== set)
            fail(path, 'asks for a value and for none');
        out['isSet'] = set;
    }
    return out;
}
function relatedOf(schema, rel, path, v) {
    const target = modelOf(schema, rel.concept);
    const inner = (at, w) => whereOf(schema, target, at, w);
    if (rel.kind === 'one') {
        if (v === null)
            return { none: {} };
        const keys = Object.keys(object(path, v));
        if (keys.length === 0 || !keys.every((k) => RELATED.includes(k)))
            return { some: inner(path, v) };
    }
    const out = {};
    const put = (k, w) => {
        if (Object.hasOwn(out, k))
            fail(path, `gives ${k} twice`);
        out[k] = w;
    };
    for (const [k, w] of Object.entries(object(path, v, rel.kind === 'one' ? RELATED : RELATED.slice(0, 3)))) {
        const at = `${path}.${k}`;
        if (k === 'is')
            put(w === null ? 'none' : 'some', w === null ? {} : inner(at, w));
        else if (k === 'isNot')
            put(w === null ? 'some' : 'none', w === null ? {} : inner(at, w));
        else
            put(k, inner(at, w));
    }
    return out;
}
/** What `select` and `include` ask a row to show. */
function shownOf(schema, m, path, a) {
    const relations = {};
    const nested = (at, k, v) => {
        const rel = m.relations && Object.hasOwn(m.relations, k) ? m.relations[k] : undefined;
        if (!rel)
            return fail(at, 'is no field or relation');
        if (Object.hasOwn(relations, k))
            fail(at, 'is asked for twice');
        const target = modelOf(schema, rel.concept);
        relations[k] = shownOf(schema, target, at, v === true ? {} : object(at, v, ['select', 'include']));
    };
    for (const [k, v] of Object.entries(object(`${path}.include`, a['include'] ?? {})))
        nested(`${path}.include.${k}`, k, v);
    if (a['select'] === undefined)
        return { columns: null, relations };
    const columns = new Set();
    for (const [k, v] of Object.entries(object(`${path}.select`, a['select']))) {
        const at = `${path}.select.${k}`;
        if (!columnOf(m, k))
            nested(at, k, v);
        else if (v === true)
            columns.add(k);
        else
            fail(at, 'is not true');
    }
    return { columns, relations };
}
const same = (v) => v;
/** Prisma's JSON as a PrismQL request. What it leaves as it is, `parseRequest` judges. */
export function prismaRequest(schema, json, options) {
    const [concept, calls] = only('query', json, 'concept');
    const m = modelOf(schema, concept) ?? fail('query', `no concept ${concept}`);
    const [op, takes] = only(`query.${concept}`, calls, 'operation');
    const a = object('args', takes);
    const request = (to, args, answer = same) => ({
        request: { op: to, concept, args: { ...present(args), ...options } },
        answer,
    });
    const filter = () => a['where'] === undefined ? undefined : whereOf(schema, m, 'args.where', a['where']);
    switch (op) {
        case 'findMany':
        case 'findFirst': {
            const { orderBy, select: _s, include: _i, ...rest } = a;
            if (op === 'findFirst' && a['take'] !== undefined)
                fail('args.take', 'is not known');
            const part = shownOf(schema, m, 'args', a);
            return request('findMany', {
                ...rest,
                where: filter(),
                select: part.columns
                    ? Object.fromEntries(['id', ...part.columns].map((c) => [c, true]))
                    : undefined,
                include: includeOf(part),
                orderBy: orderBy === undefined || Array.isArray(orderBy) ? orderBy : [orderBy],
                ...(op === 'findFirst' ? { take: 1 } : {}),
            }, (rows) => {
                const shown = partOf(rows, part);
                return op === 'findMany' ? shown : (shown[0] ?? null);
            });
        }
        case 'count': {
            if (Object.hasOwn(a, '_count'))
                fail('args._count', 'is not known');
            return request('aggregate', { ...a, where: filter(), _count: true }, (v) => v._count);
        }
        case 'aggregate':
        case 'groupBy':
        case 'updateMany':
            return request(op, { ...a, where: filter() });
        default:
            return request(op, a);
    }
}
