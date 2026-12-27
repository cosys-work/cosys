/**
 * `@cosys/patro`: Bikram Sambat (BS) dates with no dependencies. AD to BS and back for BS 1970 to
 * 2090, month and year lengths with how sure the table is of each year, Nepal's fiscal year, and the
 * months' names in English and Nepali. Out of the table's range it throws a `RangeError`.
 *
 * ```ts
 * import { bsToIso, fiscalYearOf, isoToBs, monthName } from '@cosys/patro';
 *
 * isoToBs('2026-04-14'); // { year: 2083, month: 1, day: 1 }
 * bsToIso({ year: 2082, month: 1, day: 1 }); // '2025-04-14'
 * fiscalYearOf(isoToBs('2026-11-05')).label; // '2083/84'
 * monthName(4, 'ne'); // 'साउन'
 * ```
 *
 * @module
 */
import { FIRST_YEAR, LAST_YEAR, type Evidence } from './table.js';
export { FIRST_YEAR, LAST_YEAR, type Evidence };
/**
 * Bikram Sambat dates (ADR-09 §B item 10; PLAN M39). Dates are stored in AD everywhere; BS is a way
 * of showing them. A BS date here is `{ year, month, day }` with months 1 (Baisakh) to 12 (Chaitra).
 * AD dates are calendar days, `{ year, month, day }`, with no time zone: the caller decides which
 * local day a moment falls on (Nepal's, for the apps), then converts the day.
 *
 * Out of range (before BS 1970 or after BS 2090, or the AD days they cover) is a `RangeError`, never
 * a guess.
 */
export interface DateParts {
    readonly year: number;
    readonly month: number;
    readonly day: number;
}
/** The number of days in a BS month. */
export declare function daysInMonth(year: number, month: number): number;
/** The number of days in a BS year. */
export declare function daysInYear(year: number): number;
/** How sure the table is of a year (see `table.ts`). */
export declare function evidenceOf(year: number): Evidence;
/** Whether a BS date is a day in the table: a year in range, a month 1 to 12, a day in that month. */
export declare function isValidBs(date: DateParts): boolean;
/** The first AD day the table covers. */
export declare const FIRST_AD: DateParts;
/** The last AD day the table covers. */
export declare const LAST_AD: DateParts;
/** BS to AD. */
export declare function toAd(date: DateParts): DateParts;
/** AD to BS. */
export declare function toBs(date: DateParts): DateParts;
/** An AD day written `YYYY-MM-DD`, to BS. */
export declare function isoToBs(iso: string): DateParts;
/** A BS date to its AD day, written `YYYY-MM-DD`. */
export declare function bsToIso(date: DateParts): string;
/**
 * Nepal's fiscal year runs from 1 Shrawan (month 4) to the end of Asar (month 3). The year a BS date
 * falls in is named by its first year and the last two digits of the next, as "2082/83".
 */
export interface FiscalYear {
    readonly first: number;
    readonly label: string;
    /** 1 Shrawan of `first`, in AD, `YYYY-MM-DD`. */
    readonly startsOn: string;
    /** The last day of Asar of `first + 1`, in AD, when the table has it. */
    readonly endsOn: string | null;
}
/** The fiscal year a BS date falls in. */
export declare function fiscalYearOf(date: DateParts): FiscalYear;
/** The fiscal year that starts on 1 Shrawan of the BS year `first`. */
export declare function fiscalYear(first: number): FiscalYear;
/**
 * The months' names. English as the Nepal Government's notices in English commonly spell them;
 * Nepali as the Ministry of Home Affairs' gazette notices write them. Spellings vary between
 * sources (see the README); these are the defaults, and an app may show its own.
 */
export declare const MONTHS_EN: readonly ["Baisakh", "Jestha", "Asar", "Shrawan", "Bhadra", "Asoj", "Kartik", "Mangsir", "Poush", "Magh", "Falgun", "Chaitra"];
/** The months' names in Nepali, Baisakh first. */
export declare const MONTHS_NE: readonly ["वैशाख", "जेठ", "असार", "साउन", "भदौ", "असोज", "कात्तिक", "मङ्सिर", "पुस", "माघ", "फागुन", "चैत"];
/** A month's name (1 is Baisakh) in English or Nepali. */
export declare function monthName(month: number, language: 'en' | 'ne'): string;
