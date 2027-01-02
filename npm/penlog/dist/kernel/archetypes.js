/**
 * How the records of one entity come together as one value, by the archetype of their kind. Every device that holds the same
 * records gets the same value, in whatever order they came. The Rust crate does the same, held to `vectors/archetypes.json`.
 *
 * @module
 */
import { PenError, } from '@cosys/meta';
import { canonicalJson } from '@cosys/prismql';
const isFields = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
/** The fields that are there. One that holds `null` counts as left out. */
const held = (x) => Object.entries(x).filter(([, v]) => v !== undefined && v !== null);
const under = (path, name) => (path === '' ? name : `${path}.${name}`);
/** Why a body does not fit its archetype, or `null` when it does. With versions nothing is merged, so any body fits. */
export const misfit = (a, body) => a._tag === 'versioned' ? null : misfitIn(a, body, '');
function misfitIn(shape, x, path) {
    const what = path === '' ? 'the body' : path;
    const inFields = (each) => {
        for (const [name, value] of held(x)) {
            const why = each(name, value, under(path, name));
            if (why !== null)
                return why;
        }
        return null;
    };
    switch (shape._tag) {
        case 'monoidal':
            if (typeof x === 'number')
                return null;
            if (!isFields(x))
                return `${what} is added up, and it is not a number`;
            return inFields((_, value, at) => misfitIn(shape, value, at));
        case 'algebraic':
            if (typeof x === 'number' || Array.isArray(x))
                return null;
            if (!isFields(x))
                return `${what} is joined, and it is neither a list nor a number`;
            return inFields((_, value, at) => misfitIn(shape, value, at));
        case 'least':
            if (typeof x === 'number')
                return null;
            if (!isFields(x))
                return `${what} is joined by the least, and it is not a number`;
            return inFields((_, value, at) => misfitIn(shape, value, at));
        case 'any':
        case 'every':
            if (typeof x === 'boolean')
                return null;
            if (!isFields(x))
                return `${what} is joined as true or false, and it is neither`;
            return inFields((_, value, at) => misfitIn(shape, value, at));
        case 'ranked':
            return isFields(x) && typeof x['rank'] === 'number'
                ? null
                : `${what} is chosen by its rank, and it has no number in rank`;
        case 'product':
            if (!isFields(x))
                return `${what} is merged by its parts, and it has none`;
            return inFields((name, value, at) => {
                const part = Object.hasOwn(shape.parts, name) ? shape.parts[name] : undefined;
                return part ? misfitIn(part, value, at) : `${at} is not a part of the archetype`;
            });
        default:
            return null;
    }
}
/**
 * The value of these bodies, which come by stamp and then by id, or `null` for none. Each record counts once, so give each once. What each
 * archetype makes of them:
 *
 * - `monoidal`: the sum. An object adds up field by field.
 * - `algebraic`: the greatest of numbers and the union of lists. An object is joined field by field.
 * - `least`: the least of numbers. `any`: true once one is. `every`: true while all are. An object is joined field by field.
 * - `ranked`: the object with the highest number in `rank`, whole. Of two with one rank it is the one whose canonical JSON comes last.
 * - `numerical` and `categorical`: all of them, in order. A measurement is never merged, and a path is its steps.
 * - `ephemeral` and `versioned`: the last.
 * - `product`: each part by its own archetype, and only the parts that some record holds.
 */
export const mergedBy = (a, bodies) => bodies.length === 0 ? null : a._tag === 'versioned' ? bodies.at(-1) : mergeOf(a, bodies, '');
const shapes = (shape) => shape._tag === 'product' ? Object.values(shape.parts).flatMap(shapes) : [shape._tag];
/**
 * Whether what some records come to can stand in their place when later ones are merged in: `mergedBy(a, [value, ...later])` is the value of them
 * all. Not where every record is kept, since there the value is a list of bodies, nor with versions, where a later one names what it replaces.
 */
export const carriesOn = (a) => a._tag !== 'versioned' && !shapes(a).some((x) => x === 'numerical' || x === 'categorical');
const JOINS = ['least', 'any', 'every', 'ranked'];
/** Whether it may also be merged in any order and more than once. The union is left out, since its items stand in the order they came. */
export const inAnyOrder = (a) => a._tag !== 'versioned' && shapes(a).every((x) => JOINS.includes(x));
function mergeOf(shape, all, path) {
    switch (shape._tag) {
        case 'numerical':
        case 'categorical':
            return all;
        case 'ephemeral':
            return all.at(-1);
        case 'product':
            return byField(all, path, (name, values, at) => {
                const part = Object.hasOwn(shape.parts, name) ? shape.parts[name] : undefined;
                if (!part)
                    throw new PenError(`${at} is not a part of the archetype`);
                return mergeOf(part, values, at);
            });
        case 'ranked':
            return all.reduce(higher);
        default: {
            const what = path === '' ? 'the body' : path;
            const sorts = new Set(all.map(sortOf));
            if (sorts.size > 1)
                throw new PenError(`${what} is ${[...sorts].sort().join(' and ')} in different records`);
            if (sorts.has('a number')) {
                const numbers = all;
                // Zero is added so that it never comes out as less than zero, which JSON cannot say.
                const out = (shape._tag === 'monoidal'
                    ? numbers.reduce((a, b) => a + b, 0)
                    : numbers.reduce((a, b) => shape._tag === 'least' ? Math.min(a, b) : Math.max(a, b))) + 0;
                if (!Number.isFinite(out))
                    throw new PenError(`${what} adds up to more than a number holds`);
                return out;
            }
            if (sorts.has('true or false'))
                return shape._tag === 'every' ? all.every(Boolean) : all.some(Boolean);
            if (sorts.has('a list'))
                return union(all);
            return byField(all, path, (_, values, at) => mergeOf(shape, values, at));
        }
    }
}
const sortOf = (x) => typeof x === 'number'
    ? 'a number'
    : typeof x === 'boolean'
        ? 'true or false'
        : Array.isArray(x)
            ? 'a list'
            : 'an object';
/** The one with the higher rank. By their text when it is one rank, so that no device has to know which came first. */
const higher = (a, b) => a.rank !== b.rank ? (a.rank > b.rank ? a : b) : canonicalJson(a) >= canonicalJson(b) ? a : b;
/** What is in any of these lists, once each, in the order it was first there. */
function union(lists) {
    const out = new Map();
    for (const x of lists.flat()) {
        const text = canonicalJson(x);
        if (!out.has(text))
            out.set(text, x);
    }
    return [...out.values()];
}
/** In order of name, so that two devices name the same field when one cannot be merged. */
function byField(all, path, merge) {
    const values = new Map();
    for (const [name, value] of all.flatMap(held)) {
        const found = values.get(name);
        if (found)
            found.push(value);
        else
            values.set(name, [value]);
    }
    return Object.fromEntries([...values]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([name, some]) => [name, merge(name, some, under(path, name))]));
}
