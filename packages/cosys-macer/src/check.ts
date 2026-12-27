/**
 * The validators' checks (`spec/Macer/Validate.lean`, `Macer.Check`), one function each, written to
 * give the spec's answer on every value: lengths count characters (code points) as Lean's
 * `String.length` does, and a set is compared by its elements' encodings.
 *
 * @module
 */

import { type Codec, encode } from './codec.ts';

const chars = (s: string) => [...s];

/** An ISO 4217 code: three capital letters. */
export const isCurrency = (s: string): boolean => /^[A-Z]{3}$/.test(s);

/** An offset from UTC within ±18 hours. */
export const isOffset = (minutes: bigint): boolean => minutes >= -1080n && minutes <= 1080n;

/** A role's name: a lowercase letter, then up to 39 of `a-z` and `_`. */
export const isRoleName = (s: string): boolean => /^[a-z][a-z_]{0,39}$/.test(s);

/** A ULID's text: 26 characters of Crockford's base32, the first at most `7`. */
export const isUlid = (s: string): boolean => /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(s);

const lessThan = (a: Uint8Array, b: Uint8Array): boolean => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! < b[i]!;
  return a.length < b.length;
};

/** A set written as a list: its elements' encodings strictly ascending. */
export function isSortedSet<T>(items: readonly T[], codec: Codec<T>): boolean {
  const encoded = items.map((x) => encode(codec, x));
  return encoded.every((e, i) => i === 0 || lessThan(encoded[i - 1]!, e));
}

/** A text of `lo` to `hi` characters. */
export const isTextLength = (lo: number, hi: number, s: string): boolean => {
  const n = chars(s).length;
  return lo <= n && n <= hi;
};

/** The days in a month of a year of the proleptic Gregorian calendar. */
function daysIn(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** A civil date with no zone: year 1 to 9999, month 1 to 12, and a day its month has. */
export const isCalendarDate = (year: number, month: number, day: number): boolean =>
  year >= 1 && year <= 9999 && month >= 1 && month <= 12 && day >= 1 && day <= daysIn(year, month);

/** A time of day with no zone: hour 0 to 23 and minute 0 to 59. */
export const isClockTime = (hour: number, minute: number): boolean => hour < 24 && minute < 60;
