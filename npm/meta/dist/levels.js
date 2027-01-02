/**
 * MACER's levels as values to build and compose: metatypes, archetypes, concepts and relations.
 *
 * A level is a tagged union, matched with `match`, which does not compile while a case is missing. Every
 * value is plain data: two with the same content are the same, and they can be copied, hashed and sent.
 *
 * There are two spaces, and they are independent:
 *
 * - **The kernel's** metatypes and archetypes are sealed. They alone say how records merge, when a step
 *   needs a seal and whether a concept has versions, so every device agrees on that.
 * - **A user's** are open. Anyone declares one, with rules on what a record holds. A device that does not
 *   know one still stores, merges and sends the records, since nothing there depends on it.
 *
 * @module
 */
/** Runs the handler of the case a value is. Leaving out a case is a type error. */
export const match = (value, cases) => cases[value._tag](value);
/** The kernel's plain metatypes, in the order of their wire indices. */
export const METATYPES = [
    'temporal',
    'monetary',
    'medical',
    'cadastral',
    'organisational',
    'electoral',
    'cryptographic',
];
/** The kernel's plain archetypes, from the oldest on. */
export const ARCHETYPES = [
    'ephemeral',
    'numerical',
    'monoidal',
    'categorical',
    'algebraic',
    'least',
    'any',
    'every',
    'ranked',
];
const plain = (_tag) => ({ _tag });
/** Valid until a time: a presence, a lease, a grant. */
export const ephemeral = plain('ephemeral');
/** A measured quantity, each its own record. */
export const numerical = plain('numerical');
/** Combines with an identity: a tally, a debit. */
export const monoidal = plain('monoidal');
/** Objects and arrows that compose: the states of a request, a reporting line. */
export const categorical = plain('categorical');
/** A composite with an operation of its own: a set, an interval, a polygon. */
export const algebraic = plain('algebraic');
/** The least of numbers: the earliest day, the lowest offer. */
export const least = plain('least');
/** True once one record says so: a fault that anyone reported. */
export const any = plain('any');
/** True while every record says so: a room that all have left. */
export const every = plain('every');
/** An object with a number in `rank`: the one of the highest rank. */
export const ranked = plain('ranked');
/** A concept with versions, of any shape. */
export const versioned = (of) => {
    const shape = parseArchetype(of);
    if (shape._tag === 'versioned')
        throw new Error('a version has no versions of its own');
    return { _tag: 'versioned', of: shape };
};
/** Parts by name, each merged by its own archetype. */
export const product = (parts) => parseArchetype({ _tag: 'product', parts });
/** Domains together. The order they are given in, and one given twice, change nothing. */
export const allOf = (first, ...more) => {
    const names = new Set([first, ...more].flatMap((x) => {
        const m = parseMetatype(x);
        return m._tag === 'allOf' ? m.parts.map((p) => p._tag) : [m._tag];
    }));
    const parts = METATYPES.filter((name) => names.has(name)).map((name) => ({ _tag: name }));
    const [only] = parts;
    return parts.length === 1 && only ? only : { _tag: 'allOf', parts };
};
/** Whether records of this archetype have versions, so that a later one may take the place of an earlier. */
export const hasVersions = (a) => parseArchetype(a)._tag === 'versioned';
/** How deep products nest. */
const DEEPEST = 8;
const PART = /^[A-Za-z][A-Za-z0-9_]*$/;
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const only = (x, ...keys) => Object.keys(x).length === keys.length && keys.every((k) => Object.hasOwn(x, k));
/** How a value that is no level is called in an error. */
const said = (x) => (isObject(x) ? String(x['_tag']) : String(x));
/** Reads an archetype, from a plain name or from data that came from elsewhere, or throws with the reason. */
export function parseArchetype(x) {
    if (isObject(x) && x['_tag'] === 'versioned') {
        if (!only(x, '_tag', 'of'))
            throw new Error('archetype versioned has one shape, in of');
        return { _tag: 'versioned', of: parseShape(x['of'], 0) };
    }
    return parseShape(x, 0);
}
function parseShape(x, depth) {
    if (isObject(x) && x['_tag'] === 'product') {
        const { parts } = x;
        if (!only(x, '_tag', 'parts') || !isObject(parts) || Object.keys(parts).length === 0)
            throw new Error('archetype product has parts by name');
        if (depth === DEEPEST)
            throw new Error(`archetype product is nested deeper than ${DEEPEST}`);
        const read = Object.entries(parts).map(([name, part]) => {
            if (!PART.test(name))
                throw new Error(`${name} cannot name a part`);
            return [name, parseShape(part, depth + 1)];
        });
        return { _tag: 'product', parts: Object.fromEntries(read) };
    }
    const name = isObject(x) && only(x, '_tag') ? x['_tag'] : x;
    const found = ARCHETYPES.find((a) => a === name);
    if (!found)
        throw new Error(`archetype ${said(x)} is not one of ${ARCHETYPES.join(', ')}`);
    return { _tag: found };
}
/** Reads a metatype, from a plain name or from data that came from elsewhere, or throws with the reason. */
export function parseMetatype(x) {
    if (isObject(x) && x['_tag'] === 'allOf') {
        const { parts } = x;
        if (!only(x, '_tag', 'parts') || !Array.isArray(parts) || parts.length < 2)
            throw new Error('metatype allOf has two parts or more');
        const [first, ...more] = parts.map(parseMetatype);
        return allOf(first, ...more);
    }
    const name = isObject(x) && only(x, '_tag') ? x['_tag'] : x;
    const found = METATYPES.find((m) => m === name);
    if (!found)
        throw new Error(`metatype ${said(x)} is not one of ${METATYPES.join(', ')}`);
    return { _tag: found };
}
/** The field is there in every record. */
export const has = (field) => ({ _tag: 'has', field });
/** The field, where a record has it, holds one of these texts. */
export const among = (field, values) => ({
    _tag: 'among',
    field,
    values: [...new Set(values)].sort(),
});
/** The field, where a record has it, holds a number from `min` to `max`. */
export const within = (field, range) => ({ _tag: 'within', field, ...range });
const NAME = /^[a-z][a-z0-9-]*$/;
function named(what, name, version) {
    if (!NAME.test(name))
        throw new Error(`${name} cannot name ${what}: it is lower case, with dashes`);
    if (!Number.isSafeInteger(version) || version < 1)
        throw new Error(`${name}: a version is a whole number from 1`);
}
function kind(_tag, o) {
    named(`a ${_tag}`, o.name, o.version);
    if ([...METATYPES, ...ARCHETYPES, 'versioned', 'product'].includes(o.name))
        throw new Error(`${o.name} is the kernel's own name`);
    const all = [...(o.from ?? []).flatMap((k) => k.rules), ...(o.rules ?? [])].map(parseRule);
    const rules = [...new Map(all.map((r) => [textOf(r), r])).entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([, r]) => r);
    return { _tag, name: o.name, version: o.version, rules };
}
/** Declares a domain of your own, such as `clinical`, with what a value in it has to say. */
export const metatype = (o) => kind('metatype', o);
/** Declares a shape of your own, such as `address`. How its records merge stays the kernel's to say. */
export const archetype = (o) => kind('archetype', o);
/** Reads a user's metatype or archetype from data that came from elsewhere, or throws with the reason. */
export function parseKind(x) {
    if (!isObject(x) || !only(x, '_tag', 'name', 'version', 'rules') || !Array.isArray(x['rules']))
        throw new Error('a metatype or an archetype of a user has a name, a version and rules');
    const { _tag, name, version, rules } = x;
    if (_tag !== 'metatype' && _tag !== 'archetype')
        throw new Error(`${said(x)} is neither a metatype nor an archetype`);
    return kind(_tag, {
        name: String(name),
        version: Number(version),
        rules: rules.map(parseRule),
    });
}
function parseRule(x) {
    const bad = () => {
        throw new Error(`rule ${said(x)} is not one of has, among, within`);
    };
    if (!isObject(x) || typeof x['field'] !== 'string')
        return bad();
    const { _tag, field, values, min, max, ...rest } = x;
    if (Object.keys(rest).length > 0)
        return bad();
    const end = (n) => n === undefined || Number.isFinite(n);
    if (_tag === 'has' && only(x, '_tag', 'field'))
        return has(field);
    if (_tag === 'among' && Array.isArray(values) && values.every((v) => typeof v === 'string'))
        return only(x, '_tag', 'field', 'values') ? among(field, values) : bad();
    if (_tag === 'within' && values === undefined && end(min) && end(max))
        return within(field, {
            ...(min !== undefined && { min }),
            ...(max !== undefined && { max }),
        });
    return bad();
}
/** Why a body breaks a rule of one of these kinds, or `null`. */
export function bodyRefusal(kinds, body) {
    for (const k of kinds)
        for (const rule of k.rules) {
            const { field } = rule;
            const value = isObject(body) && Object.hasOwn(body, field) ? body[field] : undefined;
            const why = match(rule, {
                has: () => (value === undefined ? 'is missing' : null),
                among: ({ values }) => value === undefined || values.some((v) => v === value)
                    ? null
                    : `is not one of ${values.join(', ')}`,
                within: ({ min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY }) => value === undefined || (typeof value === 'number' && value >= min && value <= max)
                    ? null
                    : 'is outside its range',
            });
            if (why)
                return `${field} ${why}, which ${k.name}@${k.version} asks for`;
        }
    return null;
}
/** A text, or one of the texts given. */
export const text = (options) => ({ type: 'string', ...options });
/** A number, in the range given. */
export const number = (options) => ({ type: 'number', ...options });
/** Yes or no. */
export const flag = (options) => ({ type: 'boolean', ...options });
/** This record names one of the other concept. */
export const one = (concept, role) => ({
    kind: 'one',
    concept,
    role,
});
/** Records of the other concept name this one. */
export const many = (concept, role) => ({
    kind: 'many',
    concept,
    role,
});
/** Declares a concept, or throws with what is wrong in it. */
export function concept(o) {
    named('a concept', o.name, o.version);
    const relations = (o.relations ?? {});
    for (const name of [...Object.keys(o.fields), ...Object.keys(relations)])
        if (!PART.test(name))
            throw new Error(`${o.name}: ${name} cannot name a field or a relation`);
    const twice = Object.keys(relations).find((name) => Object.hasOwn(o.fields, name));
    if (twice)
        throw new Error(`${o.name}: ${twice} is both a field and a relation`);
    const kinds = kindsOf(o.name, o.kinds ?? []);
    for (const k of kinds)
        for (const rule of k.rules) {
            const why = ruleRefusal(rule, o.fields);
            if (why)
                throw new Error(`${o.name}: ${rule.field} ${why}, which ${k.name}@${k.version} asks for`);
        }
    const roles = [
        ...new Set(Object.values(relations).flatMap((r) => (r.kind === 'one' ? [r.role] : []))),
    ];
    return {
        concept: {
            name: o.name,
            version: o.version,
            metatype: parseMetatype(o.metatype),
            archetype: parseArchetype(o.archetype),
            roles: roles.sort(),
            ...(kinds.length > 0 && { kinds }),
        },
        fields: o.fields,
        relations,
    };
}
/** Kinds as a set, in one order. */
function kindsOf(concept, given) {
    const byKey = new Map();
    for (const k of given) {
        const key = `${k._tag} ${k.name}@${k.version}`;
        const other = byKey.get(key);
        if (other && textOf(other) !== textOf(k))
            throw new Error(`${concept}: ${k.name}@${k.version} is declared in two ways`);
        byKey.set(key, parseKind(k));
    }
    return [...byKey].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, k]) => k);
}
/** Why no record with these fields could keep the rule, or `null`. */
function ruleRefusal(rule, fields) {
    const f = Object.hasOwn(fields, rule.field) ? fields[rule.field] : undefined;
    if (!f)
        return 'is no field';
    return match(rule, {
        has: () => (f.optional ? 'is optional' : null),
        among: () => (f.type === 'string' ? null : 'is no text'),
        within: () => (f.type === 'number' ? null : 'is no number'),
    });
}
/**
 * A concept with all that another has, and more. It keeps the metatype, the archetype and every rule, and
 * changes no field or relation, so a reader of the first can read the second.
 */
export function extend(base, more) {
    const held = [...Object.keys(base.fields), ...Object.keys(base.relations)];
    const added = [...Object.keys(more.fields ?? {}), ...Object.keys(more.relations ?? {})];
    const again = added.find((name) => held.includes(name));
    if (again)
        throw new Error(`${more.name}: ${base.concept.name} has ${again} already`);
    return concept({
        name: more.name,
        version: more.version,
        metatype: base.concept.metatype,
        archetype: base.concept.archetype,
        kinds: [...(base.concept.kinds ?? []), ...(more.kinds ?? [])],
        fields: { ...base.fields, ...more.fields },
        relations: { ...base.relations, ...more.relations },
    });
}
/** The text of a declaration, the same for the same content however it was written. Hash it to name it. */
export const declarationText = (d) => textOf(d);
function textOf(x) {
    if (Array.isArray(x))
        return `[${x.map(textOf).join(',')}]`;
    if (!isObject(x))
        return JSON.stringify(x);
    const entries = Object.entries(x).filter(([, v]) => v !== undefined);
    return `{${entries
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => `${JSON.stringify(k)}:${textOf(v)}`)
        .join(',')}}`;
}
/** The relations of these names, each from where the last one led. None at all leads from a concept to itself. */
export function path(all, from, ...names) {
    let at = from;
    const steps = [];
    if (!Object.hasOwn(all, at))
        throw new Error(`${at} is not declared`);
    for (const name of names) {
        const { relations } = all[at];
        const link = Object.hasOwn(relations, name) ? relations[name] : undefined;
        if (!link)
            throw new Error(`${at} has no relation ${name}`);
        if (!Object.hasOwn(all, link.concept))
            throw new Error(`${link.concept} is not declared`);
        steps.push(link);
        at = link.concept;
    }
    return { from, to: at, kind: kindOfSteps(steps), steps };
}
const kindOfSteps = (steps) => steps.some((s) => s.kind === 'many') ? 'many' : 'one';
/** One path and then another, which begins where the first ends. */
export function andThen(first, next) {
    if (first.to !== next.from)
        throw new Error(`a path to ${first.to} is not followed by one from ${next.from}`);
    const steps = [...first.steps, ...next.steps];
    return { from: first.from, to: next.to, kind: kindOfSteps(steps), steps };
}
/** The records that a path leads to from one record, each once. It reads every record given, also replaced ones. */
export function follow(all, records, start, along) {
    const keyOf = (name) => {
        const c = all[name].concept;
        return `${c.name}@${c.version}`;
    };
    if (start.concept !== keyOf(along.from))
        return [];
    let at = [start];
    for (const step of along.steps) {
        const key = keyOf(step.concept);
        const ids = new Set(at.map((r) => r.id));
        const named = new Set(at.flatMap((r) => r.refs.filter((x) => x.role === step.role).map((x) => x.target)));
        at = records.filter((r) => r.concept === key &&
            (step.kind === 'one'
                ? named.has(r.id)
                : r.refs.some((x) => x.role === step.role && ids.has(x.target))));
    }
    return [...at];
}
