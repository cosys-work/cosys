/** Says whether two values count as the same. */
export type Equal<A> = (a: A, b: A) => boolean;

const isPlain = (value: object): boolean => {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
};

const sameRecord = (a: object, b: object): boolean => {
  const keys = Reflect.ownKeys(a);
  return (
    keys.length === Reflect.ownKeys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && equals(Reflect.get(a, k), Reflect.get(b, k)))
  );
};

/** Each member of `a` is matched with a different member of `b`. */
const sameSet = (a: ReadonlySet<unknown>, b: ReadonlySet<unknown>): boolean => {
  if (a.size !== b.size) return false;
  const left = [...b].filter((x) => !a.has(x));
  return [...a].every((x) => {
    if (b.has(x)) return true;
    const at = left.findIndex((y) => equals(x, y));
    if (at >= 0) left.splice(at, 1);
    return at >= 0;
  });
};

/**
 * Compares by content: arrays, plain objects, maps (whose keys are looked up as `Map` does), sets
 * and dates. `NaN` equals itself. Functions and instances of other classes are equal only to
 * themselves, since their content may be private. The values must not contain cycles.
 */
export function equals(a: unknown, b: unknown): boolean {
  if (a === b || (a !== a && b !== b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => equals(x, b[i]));
  if (a instanceof Map && b instanceof Map)
    return a.size === b.size && [...a].every(([k, v]) => b.has(k) && equals(v, b.get(k)));
  if (a instanceof Set && b instanceof Set) return sameSet(a, b);
  if (a instanceof Date && b instanceof Date) return equals(a.getTime(), b.getTime());
  return isPlain(a) && isPlain(b) && sameRecord(a, b);
}
