/** Sets of small numbers as bits, for what is ordered by containment (`members.ts`, `seals.ts`). */

export const bit = (at: number): bigint => 1n << BigInt(at);
export const has = (set: bigint, at: number): boolean => (set & bit(at)) !== 0n;
export const within = (a: bigint, b: bigint): boolean => (a & ~b) === 0n;
