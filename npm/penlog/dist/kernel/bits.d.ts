/** Sets of small numbers as bits, for what is ordered by containment (`members.ts`, `seals.ts`). */
export declare const bit: (at: number) => bigint;
export declare const has: (set: bigint, at: number) => boolean;
export declare const within: (a: bigint, b: bigint) => boolean;
