/**
 * One map for every copy of this package in a process.
 *
 * An install can hold two copies of `@cosys/record`, one for the app and one for `@cosys/peer`. With
 * a registry in each, a kind the app registered was unknown to the other, so no row of it travelled
 * and nothing said why (2026-12-27). The maps are kept on `globalThis` under a registered symbol, so
 * a second copy finds the first one's. The name carries a version: change it with the shape of what
 * the map holds, and copies that disagree on the shape stop sharing.
 *
 * @module
 */

/** The process's map called `name`, made by `seed` the first time any copy asks for it. */
export function sharedMap<K, V>(name: string, seed: () => Iterable<readonly [K, V]>): Map<K, V> {
  const key = Symbol.for(`@cosys/record/${name}/v1`);
  const shared = globalThis as unknown as Record<symbol, Map<K, V> | undefined>;
  return (shared[key] ??= new Map(seed()));
}
