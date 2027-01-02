/**
 * The archetype fixes the merge rule (ADR-37 §3), which is the effect theory's equations
 * (ADR-41 §3): this module gives each archetype's merge as a value with the equations it claims, so
 * a law test can check the claim and a reader can see when a step needs a seal.
 *
 * @module
 */
import { match, parseArchetype } from './levels.js';
/** A join: commutative, associative, idempotent. Applies in any order, any number of times. */
export const isJoin = (m) => m.commutative && m.idempotent;
// The merges the archetypes name.
/** Algebraic: set union, a join. */
export const unionMerge = () => ({
    empty: new Set(),
    combine: (a, b) => new Set([...a, ...b]),
    commutative: true,
    idempotent: true,
    equals: (a, b) => a.size === b.size && [...a].every((x) => b.has(x)),
});
/** Algebraic: the maximum of numbers, a join. */
export const maxMerge = {
    empty: Number.NEGATIVE_INFINITY,
    combine: (a, b) => Math.max(a, b),
    commutative: true,
    idempotent: true,
};
/** Least: the minimum of numbers, a join. */
export const minMerge = {
    empty: Number.POSITIVE_INFINITY,
    combine: (a, b) => Math.min(a, b),
    commutative: true,
    idempotent: true,
};
/** Any: true once one says so, a join. */
export const anyMerge = {
    empty: false,
    combine: (a, b) => a || b,
    commutative: true,
    idempotent: true,
};
/** Every: true while each says so, a join. */
export const everyMerge = {
    empty: true,
    combine: (a, b) => a && b,
    commutative: true,
    idempotent: true,
};
/**
 * Ranked: the one of the highest rank, a join. Of two with one rank it is the one whose text comes last, so
 * `textOf` has to give the same text for the same value on every device, as canonical JSON does.
 */
export const rankedMerge = (textOf) => ({
    empty: null,
    combine: (a, b) => {
        if (!a)
            return b;
        if (!b)
            return a;
        if (a.rank !== b.rank)
            return a.rank > b.rank ? a : b;
        return textOf(a) >= textOf(b) ? a : b;
    },
    commutative: true,
    idempotent: true,
});
/**
 * Monoidal: a sum. Commutative and associative but not idempotent, so it is applied to a set of
 * records (each counted once by id), never to a stream of deliveries.
 */
export const sumMerge = {
    empty: 0,
    combine: (a, b) => a + b,
    commutative: true,
    idempotent: false,
};
/** The merge that keeps the latest by stamp, ties to the higher id. */
export const latestMerge = () => ({
    empty: null,
    combine: (a, b) => {
        if (!a)
            return b;
        if (!b)
            return a;
        if (a.stamp !== b.stamp)
            return a.stamp > b.stamp ? a : b;
        return a.id >= b.id ? a : b;
    },
    commutative: true,
    idempotent: true,
});
/**
 * Several merges as one, each on its own part. It is a join when every part is, and applies in any order when
 * every part does.
 */
export const productMerge = (parts) => {
    const names = Object.keys(parts);
    const each = (f) => names.map(f);
    const made = (f) => Object.fromEntries(each((name) => [name, f(name)]));
    const same = (name, a, b) => (parts[name].equals ?? Object.is)(a[name], b[name]);
    return {
        empty: made((name) => parts[name].empty),
        combine: (a, b) => made((name) => parts[name].combine(a[name], b[name])),
        commutative: each((name) => parts[name].commutative).every(Boolean),
        idempotent: each((name) => parts[name].idempotent).every(Boolean),
        equals: (a, b) => names.every((name) => same(name, a, b)),
    };
};
/** Each archetype's rule for merging and seals (ADR-37 §3). */
export const ARCHETYPE_RULES = {
    ephemeral: {
        merges: 'expires by itself; renewing is a new record',
        sealWhen: 'never for expiry',
        coordinationFree: true,
    },
    numerical: {
        merges: 'never merged: each reading is its own record; units convert by table',
        sealWhen: 'never',
        coordinationFree: true,
    },
    monoidal: {
        merges: 'combined in any order when the operation is commutative',
        sealWhen: 'a bound must hold, such as a balance staying at zero or above',
        coordinationFree: false,
    },
    categorical: {
        merges: 'arrows extend a path; paths declared equal merge in any order',
        sealWhen: 'two authors apply different arrows from one object with no equation making them agree',
        coordinationFree: false,
    },
    algebraic: {
        merges: 'through its operation when that is commutative and idempotent',
        sealWhen: 'its operation depends on order',
        coordinationFree: false,
    },
    least: {
        merges: 'the least of numbers, field by field',
        sealWhen: 'never',
        coordinationFree: true,
    },
    any: {
        merges: 'true once one record says so, field by field',
        sealWhen: 'never',
        coordinationFree: true,
    },
    every: {
        merges: 'true while every record says so, field by field',
        sealWhen: 'never',
        coordinationFree: true,
    },
    ranked: {
        merges: 'the one of the highest rank, whole',
        sealWhen: 'never',
        coordinationFree: true,
    },
};
/** The rule for merging and seals of any archetype, put together from those of its parts. */
export function ruleOf(archetype) {
    const a = parseArchetype(archetype);
    switch (a._tag) {
        case 'versioned': {
            const of = ruleOf(a.of);
            return {
                merges: 'every version is kept; two made from one both stay until a later one names both',
                sealWhen: `one version has to be the current one; and for each version: ${of.sealWhen}`,
                coordinationFree: of.coordinationFree,
            };
        }
        case 'product': {
            const parts = Object.entries(a.parts).map(([name, part]) => [name, ruleOf(part)]);
            return {
                merges: parts.map(([name, r]) => `${name}: ${r.merges}`).join('; '),
                sealWhen: parts.map(([name, r]) => `${name}: ${r.sealWhen}`).join('; '),
                coordinationFree: parts.every(([, r]) => r.coordinationFree),
            };
        }
        default:
            return ARCHETYPE_RULES[a._tag];
    }
}
/**
 * Whether a step on this archetype needs a seal, given what the concept declares. A monoidal step
 * with no bound, a categorical step whose competing arrows have an equation, and an algebraic step
 * whose operation is a join all run without one. A product needs one when a part does.
 */
export function needsSeal(archetype, declared = {}) {
    return match(parseArchetype(archetype), {
        ephemeral: () => false,
        numerical: () => false,
        monoidal: () => declared.bound === true,
        categorical: () => declared.competingArrowsAgree !== true,
        algebraic: () => declared.operationIsJoin !== true,
        least: () => false,
        any: () => false,
        every: () => false,
        ranked: () => false,
        product: ({ parts }) => Object.entries(parts).some(([name, part]) => needsSeal(part, declared.parts?.[name])),
        versioned: ({ of }) => declared.oneCurrent === true || needsSeal(of, declared),
    });
}
