/**
 * The operations a schema gives, each with a JSON Schema (2020-12) of what it takes. The schemas say
 * what `parseRequest` and the engine's body check say, so a caller in another language can refuse a
 * request before sending it. `openApi` lists them as one document to generate a client from.
 *
 * @module
 */
import { ALL, EVERYTHING, MAX_DEPTH, OPS, SCALAR_COLUMNS, testsOf } from './request.js';
import { canUpsert, isVersioned, modelOf } from './schema.js';
const WRITES = ['create', 'update', 'updateMany', 'upsert', 'delete'];
/** Whether a concept has an operation. */
export function allows(m, op) {
    switch (op) {
        case 'update':
        case 'updateMany':
            return isVersioned(m);
        case 'upsert':
            return canUpsert(m);
        case 'delete':
            return Boolean(m.delete);
        default:
            return true;
    }
}
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
/** Every operation the schema gives. One a concept does not allow is absent. */
export const operationsOf = (schema) => Object.entries(schema).flatMap(([concept, m]) => OPS.filter((op) => allows(m, op)).map((op) => ({
    id: `${concept}.${op}`,
    concept,
    op,
    path: `/${concept}/${op}`,
    writes: WRITES.includes(op),
    args: ref(`${concept}.${op}`),
})));
const TEXT = { type: 'string', minLength: 1 };
const TEXTS = { type: 'array', items: { type: 'string' } };
/** What a request asks for: everything, or records by their ids. */
const ASKS = {
    anyOf: [
        { const: EVERYTHING },
        {
            type: 'array',
            items: { type: 'string', minLength: 1, not: { const: ALL } },
            minItems: 1,
            uniqueItems: true,
        },
    ],
};
const WHOLE = {
    type: 'integer',
    minimum: -Number.MAX_SAFE_INTEGER,
    maximum: Number.MAX_SAFE_INTEGER,
};
const ID = closed({ id: TEXT }, ['id']);
function closed(properties, required = [], more = {}) {
    return { type: 'object', properties, required, additionalProperties: false, ...more };
}
const mapOf = (names, f) => Object.fromEntries(names.map((n) => [n, f(n)]));
/** At least one of the names, each `true`. */
const someTrue = (names) => closed(mapOf(names, () => ({ const: true })), [], { minProperties: 1 });
function fieldSchema(f) {
    if (f.type === 'string')
        return f.oneOf ? { type: 'string', enum: f.oneOf } : { type: 'string' };
    if (f.type === 'boolean')
        return { type: 'boolean' };
    return {
        type: 'number',
        ...(f.min === undefined ? {} : { minimum: f.min }),
        ...(f.max === undefined ? {} : { maximum: f.max }),
    };
}
const testSchema = (type) => ({
    anyOf: [
        { type },
        closed(mapOf(testsOf(type), (t) => t === 'in' || t === 'notIn'
            ? { type: 'array', items: { type } }
            : { type: t === 'isSet' ? 'boolean' : type }), [], { minProperties: 1 }),
    ],
});
const READ = {
    asOf: { ...WHOLE, description: 'Records stamped at or before this time only.' },
    versions: { enum: ['live', 'all'], description: 'all: replaced and ended records too.' },
    under: { type: 'string', minLength: 1, description: 'Answer over the close of this name.' },
    asHeld: { type: 'boolean', description: 'Answer from what the server holds now, marked so.' },
};
/** `under` waits for a close and `asHeld` waits for nothing, so a read gives one of them. */
const ONE_STANDING = {
    not: { required: ['under', 'asHeld'], properties: { asHeld: { const: true } } },
};
/** The JSON Schemas of one concept, by definition name. */
function conceptDefinitions(schema, name, m) {
    const columns = { ...m.fields, ...SCALAR_COLUMNS };
    const relations = Object.entries(m.relations ?? {});
    const numbers = Object.keys(m.fields).filter((f) => m.fields[f]?.type === 'number');
    const out = {};
    // One definition for each depth, so the bound `parseRequest` keeps is in the schema too.
    for (let d = 1; d <= MAX_DEPTH; d += 1) {
        const last = d === MAX_DEPTH;
        const deeper = (concept) => last ? false : ref(`${concept}.where${d + 1}`);
        const each = { type: 'array', items: deeper(name) };
        out[`${name}.where${d}`] = closed({
            ...mapOf(Object.keys(columns), (c) => testSchema(columns[c].type)),
            ...Object.fromEntries(relations.map(([r, { concept }]) => [
                r,
                closed(mapOf(['some', 'none', 'every'], () => deeper(concept)), [], { minProperties: 1 }),
            ])),
            AND: each,
            OR: each,
            NOT: deeper(name),
        });
        out[`${name}.include${d}`] = closed(Object.fromEntries(relations.map(([r, { concept }]) => [
            r,
            {
                anyOf: [
                    { const: true },
                    closed({ include: last ? false : ref(`${concept}.include${d + 1}`) }),
                ],
            },
        ])));
    }
    const where = ref(`${name}.where1`);
    out[`${name}.findMany`] = closed({
        where,
        select: someTrue(Object.keys(columns)),
        include: ref(`${name}.include1`),
        orderBy: {
            type: 'array',
            items: closed(mapOf(Object.keys(columns), () => ({ enum: ['asc', 'desc'] })), [], { minProperties: 1, maxProperties: 1 }),
        },
        take: { ...WHOLE, minimum: 1 },
        ...READ,
    }, [], ONE_STANDING);
    out[`${name}.findUnique`] = closed({
        where: closed({
            id: { type: 'string' },
            ...mapOf(m.unique ?? [], (u) => ({ type: m.fields[u].type })),
        }, [], { minProperties: 1, maxProperties: 1 }),
        asHeld: { type: 'boolean' },
    }, ['where']);
    const folds = {
        _count: { const: true },
        ...mapOf(numbers.length > 0 ? ['_sum', '_avg', '_min', '_max'] : [], () => someTrue(numbers)),
    };
    const aggregate = { where, ...folds, ...READ };
    const asked = { anyOf: Object.keys(folds).map((k) => ({ required: [k] })), ...ONE_STANDING };
    // A bounded sum is read whole for one entity, as `needOf` requires.
    const bounded = m.bound && {
        type: 'object',
        required: ['_sum'],
        properties: { _sum: { type: 'object', required: [m.bound.field] } },
    };
    const whole = {
        type: 'object',
        required: ['where'],
        properties: {
            where: closed({ entity: { type: 'string' } }, ['entity']),
            asOf: false,
            under: false,
        },
    };
    out[`${name}.aggregate`] = closed(aggregate, [], {
        ...asked,
        ...(bounded ? { if: bounded, then: whole } : {}),
    });
    const by = {
        type: 'array',
        items: { enum: Object.keys(columns) },
        minItems: 1,
        uniqueItems: true,
    };
    out[`${name}.groupBy`] = closed({ ...aggregate, by }, ['by'], {
        ...asked,
        ...(bounded ? { allOf: [{ not: bounded }] } : {}),
    });
    const data = {
        ...mapOf(Object.keys(m.fields), (f) => fieldSchema(m.fields[f])),
        ...Object.fromEntries(relations
            .filter(([, r]) => r.kind === 'one')
            .map(([r]) => [r, closed({ connect: ID }, ['connect'])])),
    };
    const needed = Object.keys(m.fields).filter((f) => !m.fields[f]?.optional);
    out[`${name}.create`] = closed({
        data: closed({ entity: TEXT, ...data, ...(m.asks && { asks: ASKS }) }, [
            'entity',
            ...needed,
            ...(m.asks ? ['asks'] : []),
        ]),
    }, ['data']);
    const change = closed(data, [], { minProperties: 1 });
    if (allows(m, 'update'))
        out[`${name}.update`] = closed({
            where: closed({ id: TEXT, alsoReplaces: { type: 'array', items: TEXT } }, ['id']),
            data: change,
        }, ['where', 'data']);
    if (allows(m, 'updateMany'))
        out[`${name}.updateMany`] = closed({ where, data: change, asHeld: { const: true } }, [
            'data',
            'asHeld',
        ]);
    if (allows(m, 'upsert'))
        out[`${name}.upsert`] = closed({ where: closed({ entity: TEXT }, ['entity']), create: closed(data, needed), update: change }, ['where', 'create', 'update']);
    if (m.delete)
        out[`${name}.delete`] =
            m.delete === true
                ? closed({ where: ID }, ['where'])
                : closed({ where: ID, request: TEXT }, ['where', 'request']);
    out[`${name}.row`] = {
        ...closed({
            id: { type: 'string' },
            entity: { type: 'string' },
            author: { type: 'string' },
            stamp: { type: 'number' },
            ...mapOf(Object.keys(m.fields), (f) => fieldSchema(m.fields[f])),
            ...(m.asks && { asks: { anyOf: [{ const: EVERYTHING }, TEXTS] } }),
            replacedBy: TEXTS,
            endedBy: TEXTS,
            ...Object.fromEntries(relations.map(([r, { kind, concept }]) => {
                const row = ref(`${concept}.row`);
                return [
                    r,
                    kind === 'one' ? { anyOf: [row, { type: 'null' }] } : { type: 'array', items: row },
                ];
            })),
        }, ['id']),
        description: 'select leaves fields out, and include adds relations. Only id is always there.',
    };
    return out;
}
/** The value of a fold: exact, or the side of it no later record can take back. */
const FOLD = {
    anyOf: [
        { type: ['number', 'null'] },
        closed({ atLeast: { type: 'number' } }, ['atLeast']),
        closed({ atMost: { type: 'number' } }, ['atMost']),
    ],
};
const FOLDS = {
    _count: FOLD,
    ...mapOf(['_sum', '_avg', '_min', '_max'], () => ({
        type: 'object',
        additionalProperties: FOLD,
    })),
};
const CLOSED = {
    type: 'array',
    items: { type: 'string' },
    description: 'Records this device cannot open that replace, end or ask for the end of a record that was read. The answer takes them at their word.',
};
const CUT = closed({ size: { type: 'integer' }, digest: { type: 'string' } }, ['size', 'digest']);
const KIND = { enum: ['close', 'choose', 'order'] };
const SHARED = {
    settled: {
        ...closed({
            kind: { const: 'response' },
            standing: { const: 'settled' },
            value: true,
            under: closed({ kind: KIND, subject: { type: 'string' }, commitment: { type: 'string' } }, [
                'kind',
                'subject',
                'commitment',
            ]),
            closed: CLOSED,
        }, ['kind', 'standing', 'value']),
        description: 'No later record takes this back. Without `under`, later records may extend it; with it, it is fixed.',
    },
    asHeld: {
        ...closed({
            kind: { const: 'response' },
            standing: { const: 'as-held' },
            value: true,
            cut: CUT,
            closed: CLOSED,
        }, ['kind', 'standing', 'value', 'cut']),
        description: 'The answer over the records in `cut`. A later record may change it.',
    },
    effect: closed({
        kind: { const: 'effect' },
        record: { type: 'object', description: 'The record appended, as it travels.' },
        value: true,
        awaits: {
            ...TEXTS,
            description: 'Subjects whose commitments settle this record.',
        },
    }, ['kind', 'record', 'value', 'awaits']),
    effects: {
        ...closed({
            kind: { const: 'effects' },
            standing: { const: 'as-held' },
            records: { type: 'array', items: { type: 'object' } },
            value: {
                type: 'array',
                items: closed({ id: { type: 'string' }, replaces: { type: 'string' } }, [
                    'id',
                    'replaces',
                ]),
            },
            cut: CUT,
            closed: CLOSED,
            unwritten: {
                ...TEXTS,
                description: 'Only when the store failed midway: versions that matched and were not replaced.',
            },
        }, ['kind', 'standing', 'records', 'value', 'cut']),
        description: 'A new version of each that matched among the records in `cut`. One that is not held yet may match as well.',
    },
    upserted: closed({
        kind: { const: 'effect' },
        standing: { const: 'as-held' },
        did: { enum: ['create', 'update'], description: 'What it did, by the records in `cut`.' },
        record: { type: 'object', description: 'The record appended, as it travels.' },
        value: true,
        awaits: TEXTS,
        cut: CUT,
        closed: CLOSED,
    }, ['kind', 'standing', 'did', 'record', 'value', 'awaits', 'cut']),
    deferral: {
        description: 'The answer waits for a commitment, or for records a commitment names.',
        anyOf: [
            closed({
                kind: { const: 'deferral' },
                needs: KIND,
                why: { type: 'string' },
                awaits: { type: 'string' },
                seal: { type: 'string' },
                proposal: { type: ['object', 'null'], description: 'What a signer could commit now.' },
            }, ['kind', 'needs', 'why', 'awaits', 'seal', 'proposal']),
            closed({ kind: { const: 'deferral' }, needs: { const: 'records' }, missing: TEXTS }, [
                'kind',
                'needs',
                'missing',
            ]),
        ],
    },
    refusal: closed({ kind: { const: 'refusal' }, code: { type: 'string' }, reason: { type: 'string' } }, ['kind', 'code', 'reason']),
};
/** Every JSON Schema the operations refer to, by name. */
export const definitionsOf = (schema) => ({
    ...SHARED,
    ...Object.assign({}, ...Object.entries(schema).map(([name, m]) => conceptDefinitions(schema, name, m))),
});
/** What an operation answers when it answers, by status. */
function answerOf(schema, o) {
    const row = ref(`${o.concept}.row`);
    const value = o.op === 'findMany'
        ? { type: 'array', items: row }
        : o.op === 'findUnique'
            ? { anyOf: [row, { type: 'null' }] }
            : o.op === 'aggregate'
                ? closed({
                    ...FOLDS,
                    ...(modelOf(schema, o.concept)?.bound ? { passedOver: TEXTS } : {}),
                })
                : o.op === 'groupBy'
                    ? { type: 'array', items: closed({ by: { type: 'object' }, ...FOLDS }, ['by']) }
                    : row;
    const holding = (of) => ({
        allOf: [of, { type: 'object', properties: { value } }],
    });
    if (o.op === 'updateMany')
        return { 200: ref('effects'), 201: ref('effects') };
    return o.writes
        ? { 201: holding(ref(o.op === 'upsert' ? 'upserted' : 'effect')) }
        : { 200: holding({ anyOf: [ref('settled'), ref('asHeld')] }) };
}
/** An OpenAPI 3.1 document of every operation, whose schemas are JSON Schema 2020-12. */
export function openApi(schema, info) {
    const json = (s) => ({ 'application/json': { schema: s } });
    const optional = (o) => o.op === 'findMany';
    return {
        openapi: '3.1.0',
        info,
        paths: Object.fromEntries(operationsOf(schema).map((o) => [
            o.path,
            {
                post: {
                    operationId: o.id,
                    tags: [o.concept],
                    description: modelOf(schema, o.concept)?.bound && o.op === 'create'
                        ? 'Appends an entry. It counts at its place in a committed order.'
                        : o.writes
                            ? 'Appends a record. No record is changed or removed.'
                            : 'Reads. A 409 says which commitment the answer waits for.',
                    requestBody: { required: !optional(o), content: json(o.args) },
                    responses: {
                        ...Object.fromEntries(Object.entries(answerOf(schema, o)).map(([status, s]) => [
                            status,
                            { description: o.writes ? 'Appended' : 'Answered', content: json(s) },
                        ])),
                        409: {
                            description: 'Waits for a commitment, or conflicts with one',
                            content: json({ anyOf: [ref('deferral'), ref('refusal')] }),
                        },
                        default: { description: 'Refused', content: json(ref('refusal')) },
                    },
                },
            },
        ])),
        components: { schemas: definitionsOf(schema) },
    };
}
