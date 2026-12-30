/** Sets of small numbers as bits, for what is ordered by containment (`members.ts`, `seals.ts`). */
export const bit = (at) => 1n << BigInt(at);
export const has = (set, at) => (set & bit(at)) !== 0n;
export const within = (a, b) => (a & ~b) === 0n;
