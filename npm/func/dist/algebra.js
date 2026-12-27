import { identity as same } from './function.js';
/** Claims that `combine` is associative. `Laws.semigroup` tests the claim. */
export const semigroup = (combine) => ({
    associative: true,
    combine,
});
/** Claims that `combine` is associative and that `empty` changes nothing. `Laws.monoid` tests both. */
export const monoid = (empty, combine) => ({
    ...semigroup(combine),
    empty,
});
/** A monoid with a way back from every value. `Laws.group` tests that `inverse` is one. */
export const group = (empty, combine, inverse) => ({
    ...monoid(empty, combine),
    inverse,
});
/** Numbers under addition. Exact for whole numbers; decimals round, as they do everywhere. */
export const sum = group(0, (a, b) => a + b, (a) => 0 - a);
/** Numbers under multiplication. A monoid and not a group, because zero has no inverse. */
export const product = monoid(1, (a, b) => a * b);
/** The larger of two numbers. Its empty is `-Infinity`, which any number beats. */
export const max = monoid(-Infinity, (a, b) => Math.max(a, b));
/** The smaller of two numbers. Its empty is `Infinity`. */
export const min = monoid(Infinity, (a, b) => Math.min(a, b));
/** True when every one is. */
export const every = monoid(true, (a, b) => a && b);
/** True when at least one is. */
export const some = monoid(false, (a, b) => a || b);
/** Strings, joined end to end. */
export const text = monoid('', (a, b) => a + b);
/** Lists, joined end to end. */
export const list = () => monoid([], (a, b) => [...a, ...b]);
/** Functions from a type to itself, run left to right. */
export const endo = () => monoid(same, (f, g) => (a) => g(f(a)));
/** Whole numbers on a clock face of `size` hours. */
export const modulo = (size) => {
    if (!Number.isInteger(size) || size < 1)
        throw new RangeError('modulo: size must be a whole number of 1 or more');
    const wrap = (n) => ((n % size) + size) % size;
    return group(0, (a, b) => wrap(a + b), (a) => wrap(0 - a));
};
/** Combines records field by field, given a monoid for each field. */
export const struct = (fields) => {
    const keys = Object.keys(fields);
    const build = (value) => Object.fromEntries(keys.map((key) => [key, value(key)]));
    return monoid(build((key) => fields[key].empty), (a, b) => build((key) => fields[key].combine(a[key], b[key])));
};
