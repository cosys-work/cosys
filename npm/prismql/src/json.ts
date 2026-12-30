/** JSON with sorted keys, so equal values are equal text. */
export const canonicalJson = (x: unknown): string => JSON.stringify(inOrder(x));

/** A copy with the keys of every object in order. A list with no object in it is itself, so a vector costs little. */
function inOrder(given: unknown): unknown {
  if (typeof given !== 'object' || given === null) return given;
  const { toJSON } = given as { toJSON?: unknown };
  const x: unknown = typeof toJSON === 'function' ? toJSON.call(given, '') : given;
  if (typeof x !== 'object' || x === null) return x;
  if (Array.isArray(x)) {
    for (const y of x as unknown[]) if (typeof y === 'object') return x.map(inOrder);
    return x;
  }
  return Object.fromEntries(
    Object.entries(x)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => [k, inOrder(v)]),
  );
}
