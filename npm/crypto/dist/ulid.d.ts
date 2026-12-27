/**
 * ULID generation and parsing: 26-character, Crockford base32 ids that sort by creation time,
 * monotonic within a millisecond.
 *
 * @module
 */
/** Length of a ULID string: 10 time characters and 16 random ones. */
export declare const ULID_LENGTH: number;
/**
 * ADR-02 §2: ULID primary keys, generated client-side — sortable by creation time,
 * globally unique, no coordination with a server.
 *
 * **Monotonic within a millisecond**, following the ULID spec's monotonic factory: a
 * second id issued in the same millisecond increments the random component instead of
 * redrawing it, so ids issued in a loop sort in the order they were issued. Every list in
 * the app breaks a timestamp tie with the id, so this is what makes "oldest first" mean
 * what it says — it is the difference between the three pages of a scanned lab report
 * appearing in order and appearing shuffled.
 *
 * Unlike the spec's factory this never *clamps* a timestamp it was given. A caller that
 * passes an explicit time — a restore replaying a row, a test with a fixed clock — gets
 * that time encoded, even if it is in the past. Monotonicity is a tie-break, not a clock.
 */
export declare function ulid(now?: number): string;
/** Resets the monotonic state. Tests only — nothing in the app needs it. */
export declare function resetUlidMonotonicity(): void;
/** True for a well-formed ULID string (length and alphabet only). */
export declare function isUlid(value: string): boolean;
/** The millisecond timestamp encoded in a ULID. Throws when the string is not a ULID. */
export declare function ulidTime(value: string): number;
