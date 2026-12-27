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
/** The environment in force. */
export declare function environment(): Environment;
/** Runs `work` under `env`, and restores the one before it when `work` settles. */
export declare function withEnvironment<T>(env: Environment, work: () => Promise<T>): Promise<T>;
/** A simulated clock and seeded randomness: the same seed gives the same bytes, every run. */
export interface SimulatedEnvironment extends Environment {
    /** Moves the clock on by `ms`. Time never runs backwards. */
    advance(ms: number): void;
    /** A number in `0..n`, from the same seeded stream, for the harness's own choices. */
    below(n: number): number;
}
export declare function simulatedEnvironment(seed: number, start: number): SimulatedEnvironment;
