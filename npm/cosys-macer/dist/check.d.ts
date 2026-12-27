/**
 * The validators' checks (`spec/Macer/Validate.lean`, `Macer.Check`), one function each, written to
 * give the spec's answer on every value: lengths count characters (code points) as Lean's
 * `String.length` does, and a set is compared by its elements' encodings.
 *
 * @module
 */
import { type Codec } from './codec.js';
/** An ISO 4217 code: three capital letters. */
export declare const isCurrency: (s: string) => boolean;
/** An offset from UTC within ±18 hours. */
export declare const isOffset: (minutes: bigint) => boolean;
/** A role's name: a lowercase letter, then up to 39 of `a-z` and `_`. */
export declare const isRoleName: (s: string) => boolean;
/** A ULID's text: 26 characters of Crockford's base32, the first at most `7`. */
export declare const isUlid: (s: string) => boolean;
/** A set written as a list: its elements' encodings strictly ascending. */
export declare function isSortedSet<T>(items: readonly T[], codec: Codec<T>): boolean;
/** A text of `lo` to `hi` characters. */
export declare const isTextLength: (lo: number, hi: number, s: string) => boolean;
/** A civil date with no zone: year 1 to 9999, month 1 to 12, and a day its month has. */
export declare const isCalendarDate: (year: number, month: number, day: number) => boolean;
/** A time of day with no zone: hour 0 to 23 and minute 0 to 59. */
export declare const isClockTime: (hour: number, minute: number) => boolean;
