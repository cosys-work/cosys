import * as Maybe from './maybe.js';
/** A success with this value. */
export const pass = (value) => ({ type: 'pass', value });
/** A failure with this error. */
export const fail = (error) => ({ type: 'fail', error });
/** Whether it worked. */
export const isPass = (r) => r.type === 'pass';
/** Whether it failed. */
export const isFail = (r) => r.type === 'fail';
/** Runs code that may throw. `onThrow` turns what it threw, which could be anything, into an error. */
export const attempt = (run, onThrow) => {
    try {
        return pass(run());
    }
    catch (thrown) {
        return fail(onThrow(thrown));
    }
};
/** Passes a value that meets the check. `onFail` makes the error for one that does not. */
export const fromPredicate = (check, onFail) => (a) => check(a) ? pass(a) : fail(onFail(a));
/** A missing value becomes a failure with the error `onNothing` gives. */
export const fromMaybe = (onNothing) => (ma) => ma.type === 'just' ? pass(ma.value) : fail(onNothing());
/** Drops the error. */
export const toMaybe = (r) => r.type === 'pass' ? Maybe.just(r.value) : Maybe.nothing;
/** Leaves the context: one function for each case. */
export const match = (cases) => (r) => r.type === 'pass' ? cases.pass(r.value) : cases.fail(r.error);
/** Changes the value of a success. */
export const map = (f) => (r) => r.type === 'pass' ? pass(f(r.value)) : r;
/** Changes the error of a failure. */
export const mapFail = (f) => (r) => r.type === 'fail' ? fail(f(r.error)) : r;
/** Runs a next step that may itself fail. The errors of both steps are in the result's type. */
export const flatMap = (f) => (r) => r.type === 'pass' ? f(r.value) : r;
/** When both fail, the function's failure is the one kept. */
export const apply = (r) => (rf) => rf.type === 'pass' ? map(rf.value)(r) : rf;
/** The value, or a fallback made from the error. */
export const getOrElse = (fallback) => (r) => r.type === 'pass' ? r.value : fallback(r.error);
/** Tries something else after a failure. */
export const orElse = (other) => (r) => r.type === 'pass' ? r : other(r.error);
/** For tests, and for the edge of a program, where a failure can only stop it. */
export const getOrThrow = (r) => {
    if (r.type === 'pass')
        return r.value;
    if (r.error instanceof Error)
        throw r.error;
    throw new Error('the result was a failure', { cause: r.error });
};
/** Every value, or the first failure. */
export const all = (items) => {
    const values = [];
    for (const item of items) {
        if (item.type === 'fail')
            return item;
        values.push(item.value);
    }
    return pass(values);
};
/**
 * Checks a record of results, field by field. It gives the record of values, or every failure at
 * once with the field it belongs to, as a form needs.
 */
export const validate = (fields) => {
    const entries = Object.entries(fields);
    const errors = entries.flatMap(([key, r]) => (r.type === 'fail' ? [[key, r.error]] : []));
    const values = entries.flatMap(([key, r]) => (r.type === 'pass' ? [[key, r.value]] : []));
    return errors.length > 0
        ? fail(Object.fromEntries(errors))
        : pass(Object.fromEntries(values));
};
/** The monad of results, for a fixed error type. */
export const monad = () => ({ pure: pass, map, apply, flatMap });
