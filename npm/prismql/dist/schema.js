/**
 * A PrismQL schema: MACER concepts with their fields and relations. The schema decides which
 * operations exist: a concept that allows no later record has no
 * `update`, one that declares no unique field has no `findUnique` by it.
 *
 * @module
 */
import { conceptKey, ruleRefusal, parseArchetype, parseMetatype, } from '@cosys/meta';
/** The columns every row has. A field or relation may not take one of these names. */
export const ROW_COLUMNS = [
    'id',
    'entity',
    'author',
    'stamp',
    'replacedBy',
    'endedBy',
    'AND',
    'OR',
    'NOT',
];
/** Relation roles the engine writes itself. */
const ENGINE_ROLES = [
    'supersedes',
    'retracts',
    'answers',
    'asks',
    'cosigns',
    'strikes',
    'seals',
    'subject',
];
/** Concepts the engine writes itself, so no schema may declare them. */
export const COMMITMENT = 'commitment@1';
/** The concept of a signature under a commitment. The engine writes it, so no schema may declare it. */
export const ATTEST = 'attest@1';
/** Why a record may be ended: somebody's administrative duty, or a law. */
const BASES = ['administrative', 'legal'];
/**
 * A request to delete, as a concept to put in a schema: `deletionRequest: { ...deletionRequest, seal }`. It is about the same
 * entity as the records it asks for, lists them in `asks` or says `'everything'` there, and says on what basis and why. Decide in `access`, and in the log's door, who may write one.
 */
export const deletionRequest = {
    concept: {
        name: 'deletion-request',
        version: 1,
        metatype: 'organisational',
        archetype: 'categorical',
    },
    fields: {
        basis: { type: 'string', oneOf: ['administrative', 'legal'] },
        reason: { type: 'string' },
        /** The number of the order or the case, where there is one. */
        reference: { type: 'string', optional: true },
    },
    asks: true,
};
/** Thrown when a schema cannot be served as declared. */
export class SchemaError extends Error {
    name = 'SchemaError';
}
/**
 * Checks a schema and gives it back with its literal types. A commitment must have one outcome, so
 * a seal rule needs more than half of its signers: any two majorities share a signer, and a signer
 * signs one side of a conflict (`Engine.attest`).
 */
export function defineSchema(schema) {
    const keys = new Set([COMMITMENT, ATTEST]);
    for (const [name, m] of Object.entries(schema)) {
        const bad = (why) => {
            throw new SchemaError(`${name}: ${why}`);
        };
        if (!/^[a-z][A-Za-z0-9]*$/.test(name))
            bad('a concept is named in camelCase');
        try {
            parseMetatype(m.concept.metatype);
            parseArchetype(m.concept.archetype);
        }
        catch (e) {
            bad(e.message);
        }
        if (Object.hasOwn(m, 'update'))
            bad('update is no longer said here: give the concept a versioned archetype');
        const key = conceptKey(m.concept);
        if (keys.has(key))
            bad(`${key} is declared twice or is the engine's own`);
        keys.add(key);
        const relations = Object.entries(m.relations ?? {});
        for (const n of [...Object.keys(m.fields), ...relations.map(([r]) => r)]) {
            if (ROW_COLUMNS.includes(n) || !/^[A-Za-z][A-Za-z0-9_]*$/.test(n))
                bad(`${n} cannot name a field or a relation`);
        }
        for (const [n, r] of relations) {
            if (Object.hasOwn(m.fields, n))
                bad(`${n} is both a field and a relation`);
            if (!Object.hasOwn(schema, r.concept))
                bad(`${n} names ${r.concept}, not in this schema`);
            if (ENGINE_ROLES.includes(r.role))
                bad(`${n} uses the role ${r.role}, the engine's own`);
            const roles = (r.kind === 'one' ? m : schema[r.concept])?.concept.roles;
            if (roles && !roles.includes(r.role))
                bad(`${n}: the concept does not declare role ${r.role}`);
        }
        for (const u of m.unique ?? [])
            if (!Object.hasOwn(m.fields, u))
                bad(`unique ${u} is no field`);
        if (m.bound) {
            const f = Object.hasOwn(m.fields, m.bound.field) ? m.fields[m.bound.field] : undefined;
            if (f?.type !== 'number' || f.optional)
                bad('a bound is on a required number field');
            if (m.bound.min > 0)
                bad('a bound starts from an empty sum, so min is zero or below');
            if (isVersioned(m) || m.delete)
                bad('a bounded concept corrects by a new entry, so it is not versioned and has no delete');
        }
        if (m.asks) {
            const basis = Object.hasOwn(m.fields, 'basis') ? m.fields['basis'] : undefined;
            if (basis?.type !== 'string' ||
                basis.optional ||
                !basis.oneOf?.every((b) => BASES.includes(b)))
                bad(`a request needs a field basis that is one of ${BASES.join(' and ')}`);
            if (Object.hasOwn(m.fields, 'asks') || Object.hasOwn(m.relations ?? {}, 'asks'))
                bad('asks is what the request asks for, so nothing else takes that name');
            // What was ended would come back.
            if (isVersioned(m) || m.delete)
                bad('a request is not changed or ended');
        }
        if (typeof m.delete === 'string') {
            const asked = Object.hasOwn(schema, m.delete) ? schema[m.delete] : undefined;
            if (!asked)
                return bad(`delete names ${m.delete}, not in this schema`);
            if (!asked.asks)
                bad(`${m.delete} does not say asks: true, so it asks for nothing`);
            if (m.seal && !asked.seal)
                bad(`${m.delete} is read with it, so it needs a seal rule as well`);
        }
        if ((m.unique?.length || m.bound) && !m.seal)
            bad('a unique field or a bound is settled by a commitment, so it needs a seal rule');
        if (m.seal) {
            const why = ruleRefusal(m.seal);
            if (why)
                bad(why);
            if (m.seal.kind === 'lease')
                bad('a commitment is sealed by a quorum or by witnesses');
            else {
                const signers = m.seal.kind === 'quorum' ? m.seal.parties : m.seal.witnesses;
                if (m.seal.need * 2 <= signers.length)
                    bad('a seal needs more than half of its signers, or two commitments could both count');
            }
        }
    }
    return schema;
}
/** The model of a name, or `undefined`; never a property inherited from `Object`. */
export const modelOf = (schema, name) => Object.hasOwn(schema, name) ? schema[name] : undefined;
/** Whether the records of a concept have versions, so that a later one may take the place of an earlier. */
export const isVersioned = (m) => {
    const { archetype } = m.concept;
    return typeof archetype === 'object' && archetype._tag === 'versioned';
};
/**
 * Whether a concept has `upsert`. A unique value is held by whichever record a commitment chooses, so there nothing can be made
 * or updated at once.
 */
export const canUpsert = (m) => isVersioned(m) && !m.unique?.length;
/** Whether a concept lets a later record replace or end one. */
export const hasLater = (m) => isVersioned(m) || Boolean(m.delete);
/** Why a value does not fit a field, or `null`. */
export function valueRefusal(f, v) {
    switch (f.type) {
        case 'string':
            if (typeof v !== 'string')
                return 'is not a string';
            return f.oneOf && !f.oneOf.includes(v) ? `is not one of ${f.oneOf.join(', ')}` : null;
        case 'number':
            if (typeof v !== 'number' || !Number.isFinite(v))
                return 'is not a finite number';
            if (f.min !== undefined && v < f.min)
                return `is below ${f.min}`;
            return f.max !== undefined && v > f.max ? `is above ${f.max}` : null;
        case 'boolean':
            return typeof v === 'boolean' ? null : 'is not a boolean';
    }
}
/** Why a body is not one of this model's, or `null`. Unknown fields are refused. */
export function bodyRefusal(m, body) {
    if (typeof body !== 'object' || body === null || Array.isArray(body))
        return 'body is no object';
    const b = body;
    for (const k of Object.keys(b))
        if (!Object.hasOwn(m.fields, k))
            return `unknown field ${k}`;
    for (const [k, f] of Object.entries(m.fields)) {
        if (!Object.hasOwn(b, k)) {
            if (!f.optional)
                return `${k} is missing`;
            continue;
        }
        const why = valueRefusal(f, b[k]);
        if (why)
            return `${k} ${why}`;
    }
    return null;
}
