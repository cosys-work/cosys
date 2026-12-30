/**
 * The checks every reader of outside data here uses. Each throws a `RequestError` that names the part
 * refused.
 *
 * @module
 */

/** Thrown when a request is not in the language. `path` points at the part refused. */
export class RequestError extends Error {
  override readonly name = 'RequestError';
  constructor(
    readonly path: string,
    readonly why: string,
  ) {
    super(`${path}: ${why}`);
  }
}

export type Obj = Record<string, unknown>;

export const fail = (path: string, why: string): never => {
  throw new RequestError(path, why);
};

export function object(path: string, x: unknown, allowed?: readonly string[]): Obj {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return fail(path, 'is no object');
  if (allowed)
    for (const k of Object.keys(x)) if (!allowed.includes(k)) fail(`${path}.${k}`, 'is not known');
  return x as Obj;
}
export function list(path: string, x: unknown): unknown[] {
  return Array.isArray(x) ? x : fail(path, 'is no list');
}
export function text(path: string, x: unknown): string {
  return typeof x === 'string' && x !== '' ? x : fail(path, 'is no non-empty string');
}
