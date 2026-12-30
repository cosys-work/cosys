/** Patterns over JSON bodies. @module */

import type { Tile } from '../kernel/tile.ts';

/** A value that JSON can hold. */
export type Json =
  string | number | boolean | null | readonly Json[] | { readonly [k: string]: Json };

/** Whether a value holds a pattern, as `@>` does in Postgres: each key of an object, each item of a list. */
export function holds(value: unknown, pattern: Json): boolean {
  if (typeof pattern !== 'object' || pattern === null) return value === pattern;
  if (Array.isArray(pattern))
    return (
      Array.isArray(value) &&
      (pattern as readonly Json[]).every((p) => value.some((v) => holds(v, p)))
    );
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.entries(pattern).every(
      ([k, p]) => Object.hasOwn(value, k) && holds((value as Record<string, unknown>)[k], p),
    )
  );
}

/** The plain values of a pattern by path: each is checked in a packed column before a body is built. */
export function leaves(pattern: Json, path: string, out: [string, Json][]): [string, Json][] {
  if (typeof pattern !== 'object' || pattern === null) out.push([path, pattern]);
  else if (!Array.isArray(pattern))
    for (const [k, p] of Object.entries(pattern))
      if (!k.includes('.') && !k.startsWith('@')) leaves(p, path ? `${path}.${k}` : k, out);
  return out;
}

/** Whether the plain values say all that the pattern does: no lists, nothing empty, no odd names. */
const isPlain = (pattern: Json): boolean =>
  typeof pattern !== 'object' || pattern === null
    ? true
    : !Array.isArray(pattern) &&
      Object.keys(pattern).length > 0 &&
      Object.entries(pattern).every(
        ([k, p]) => !k.includes('.') && !k.startsWith('@') && isPlain(p),
      );

/** Tests one row of a tile, building its body only when its packed columns allow a match. */
export function matches(pattern: Json): (tile: Tile, at: number) => boolean {
  const plain = leaves(pattern, '', []).filter(([path]) => path !== '');
  const enough = plain.length > 0 && isPlain(pattern);
  return (tile, at) =>
    plain.every(([path, v]) => tile.value(path, at) === v) &&
    (enough || holds(tile.body(at), pattern));
}
