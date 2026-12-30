/**
 * The checks every reader of outside data here uses. Each throws a `RequestError` that names the part
 * refused.
 *
 * @module
 */
/** Thrown when a request is not in the language. `path` points at the part refused. */
export class RequestError extends Error {
    path;
    why;
    name = 'RequestError';
    constructor(path, why) {
        super(`${path}: ${why}`);
        this.path = path;
        this.why = why;
    }
}
export const fail = (path, why) => {
    throw new RequestError(path, why);
};
export function object(path, x, allowed) {
    if (typeof x !== 'object' || x === null || Array.isArray(x))
        return fail(path, 'is no object');
    if (allowed)
        for (const k of Object.keys(x))
            if (!allowed.includes(k))
                fail(`${path}.${k}`, 'is not known');
    return x;
}
export function list(path, x) {
    return Array.isArray(x) ? x : fail(path, 'is no list');
}
export function text(path, x) {
    return typeof x === 'string' && x !== '' ? x : fail(path, 'is no non-empty string');
}
