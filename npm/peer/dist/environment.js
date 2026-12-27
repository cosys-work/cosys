import { randomBytes } from './deps.js';
const DEFAULT = { now: () => Date.now(), random: (count) => randomBytes(count) };
let current = DEFAULT;
/** The environment in force. */
export function environment() {
    return current;
}
/** Runs `work` under `env`, and restores the one before it when `work` settles. */
export async function withEnvironment(env, work) {
    const before = current;
    current = env;
    try {
        return await work();
    }
    finally {
        current = before;
    }
}
export function simulatedEnvironment(seed, start) {
    // xorshift32: small, fast, and the same everywhere; a simulation's randomness, never a key's.
    let state = seed >>> 0 || 0x9e3779b9;
    const next = () => {
        state ^= state << 13;
        state >>>= 0;
        state ^= state >>> 17;
        state ^= state << 5;
        state >>>= 0;
        return state;
    };
    let clock = start;
    return {
        now: () => clock,
        random: (count) => Uint8Array.from({ length: count }, () => next() & 0xff),
        advance: (ms) => {
            if (ms < 0)
                throw new RangeError('a simulated clock does not run backwards');
            clock += ms;
        },
        below: (n) => next() % Math.max(1, n),
    };
}
