/** Says whether two values count as the same. */
export type Equal<A> = (a: A, b: A) => boolean;
/**
 * Compares by content: arrays, plain objects, maps (whose keys are looked up as `Map` does), sets
 * and dates. `NaN` equals itself. Functions and instances of other classes are equal only to
 * themselves, since their content may be private. The values must not contain cycles.
 */
export declare function equals(a: unknown, b: unknown): boolean;
