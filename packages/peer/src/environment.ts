import { randomBytes } from './deps.ts';

/**
 * **The clock and the randomness this package reads** (ADR-27 §7; PLAN M28-3). A simulation runs
 * real code under a simulated clock and seeded randomness, so the package asks for both here
 * rather than calling `Date.now()` and the entropy source directly. Production never changes it:
 * the default is the wall clock and `@cosys/crypto`'s entropy.
 *
 * `withEnvironment` swaps it for the length of one run and puts the default back after, even when
 * the run throws. It is a seam for the simulation harness and for tests, never something a screen
 * sets: a phone that ran on a seeded source would mint predictable keys.
 */
export interface Environment {
  /** Milliseconds since the epoch. */
  now(): number;
  /** `count` bytes of randomness. */
  random(count: number): Uint8Array;
}

const DEFAULT: Environment = { now: () => Date.now(), random: (count) => randomBytes(count) };

let current: Environment = DEFAULT;

/** The environment in force. */
export function environment(): Environment {
  return current;
}

/** Runs `work` under `env`, and restores the one before it when `work` settles. */
export async function withEnvironment<T>(env: Environment, work: () => Promise<T>): Promise<T> {
  const before = current;
  current = env;
  try {
    return await work();
  } finally {
    current = before;
  }
}

/** A simulated clock and seeded randomness: the same seed gives the same bytes, every run. */
export interface SimulatedEnvironment extends Environment {
  /** Moves the clock on by `ms`. Time never runs backwards. */
  advance(ms: number): void;
  /** A number in `0..n`, from the same seeded stream, for the harness's own choices. */
  below(n: number): number;
}

export function simulatedEnvironment(seed: number, start: number): SimulatedEnvironment {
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
      if (ms < 0) throw new RangeError('a simulated clock does not run backwards');
      clock += ms;
    },
    below: (n) => next() % Math.max(1, n),
  };
}
