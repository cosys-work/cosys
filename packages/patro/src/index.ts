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

import { ANCHOR_AD, FIRST_YEAR, LAST_YEAR, YEARS, type Evidence } from './table.ts';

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

const DAY_MS = 86_400_000;
const ANCHOR_MS = Date.UTC(ANCHOR_AD.year, ANCHOR_AD.month - 1, ANCHOR_AD.day);

/** The day count from BS 1970-01-01 to the start of each BS year in the table, and the end. */
const YEAR_START: readonly number[] = (() => {
  const starts = [0];
  for (const [, months] of YEARS) starts.push(starts[starts.length - 1]! + months.reduce((sum, days) => sum + days, 0));
  return starts;
})();

function row(year: number) {
  if (!Number.isInteger(year) || year < FIRST_YEAR || year > LAST_YEAR) throw new RangeError(`BS ${year} is outside ${FIRST_YEAR} to ${LAST_YEAR}`);
  return YEARS[year - FIRST_YEAR]!;
}

/** The number of days in a BS month. */
export function daysInMonth(year: number, month: number): number {
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new RangeError(`month ${month} is outside 1 to 12`);
  return row(year)[1][month - 1]!;
}

/** The number of days in a BS year. */
export function daysInYear(year: number): number {
  return row(year)[1].reduce((sum, days) => sum + days, 0);
}

/** How sure the table is of a year (see `table.ts`). */
export function evidenceOf(year: number): Evidence {
  return row(year)[2];
}

/** Whether a BS date is a day in the table: a year in range, a month 1 to 12, a day in that month. */
export function isValidBs(date: DateParts): boolean {
  if (!Number.isInteger(date.year) || date.year < FIRST_YEAR || date.year > LAST_YEAR) return false;
  if (!Number.isInteger(date.month) || date.month < 1 || date.month > 12) return false;
  return Number.isInteger(date.day) && date.day >= 1 && date.day <= daysInMonth(date.year, date.month);
}

/** The first AD day the table covers. */
export const FIRST_AD: DateParts = adOfOffset(0);
/** The last AD day the table covers. */
export const LAST_AD: DateParts = adOfOffset(YEAR_START[YEAR_START.length - 1]! - 1);

function adOfOffset(offset: number): DateParts {
  const at = new Date(ANCHOR_MS + offset * DAY_MS);
  return { year: at.getUTCFullYear(), month: at.getUTCMonth() + 1, day: at.getUTCDate() };
}

/** BS to AD. */
export function toAd(date: DateParts): DateParts {
  if (!isValidBs(date)) throw new RangeError(`BS ${date.year}-${date.month}-${date.day} is not a date in the table`);
  let offset = YEAR_START[date.year - FIRST_YEAR]!;
  for (let month = 1; month < date.month; month += 1) offset += daysInMonth(date.year, month);
  return adOfOffset(offset + date.day - 1);
}

/** AD to BS. */
export function toBs(date: DateParts): DateParts {
  const ms = Date.UTC(date.year, date.month - 1, date.day);
  const check = new Date(ms);
  if (check.getUTCFullYear() !== date.year || check.getUTCMonth() !== date.month - 1 || check.getUTCDate() !== date.day) {
    throw new RangeError(`AD ${date.year}-${date.month}-${date.day} is not a date`);
  }
  const offset = Math.round((ms - ANCHOR_MS) / DAY_MS);
  if (offset < 0 || offset >= YEAR_START[YEAR_START.length - 1]!) throw new RangeError(`AD ${date.year}-${date.month}-${date.day} is outside the table`);
  let index = 0;
  while (YEAR_START[index + 1]! <= offset) index += 1;
  const year = FIRST_YEAR + index;
  let left = offset - YEAR_START[index]!;
  let month = 1;
  while (left >= daysInMonth(year, month)) {
    left -= daysInMonth(year, month);
    month += 1;
  }
  return { year, month, day: left + 1 };
}

/** An AD day written `YYYY-MM-DD`, to BS. */
export function isoToBs(iso: string): DateParts {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (match === null) throw new RangeError(`${iso} is not YYYY-MM-DD`);
  return toBs({ year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) });
}

/** A BS date to its AD day, written `YYYY-MM-DD`. */
export function bsToIso(date: DateParts): string {
  const ad = toAd(date);
  return `${ad.year}-${String(ad.month).padStart(2, '0')}-${String(ad.day).padStart(2, '0')}`;
}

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
export function fiscalYearOf(date: DateParts): FiscalYear {
  if (!isValidBs(date)) throw new RangeError(`BS ${date.year}-${date.month}-${date.day} is not a date in the table`);
  const first = date.month >= 4 ? date.year : date.year - 1;
  return fiscalYear(first);
}

/** The fiscal year that starts on 1 Shrawan of the BS year `first`. */
export function fiscalYear(first: number): FiscalYear {
  const startsOn = bsToIso({ year: first, month: 4, day: 1 });
  const next = first + 1;
  const endsOn = next <= LAST_YEAR ? bsToIso({ year: next, month: 3, day: daysInMonth(next, 3) }) : null;
  return { first, label: `${first}/${String((first + 1) % 100).padStart(2, '0')}`, startsOn, endsOn };
}

/**
 * The months' names. English as the Nepal Government's notices in English commonly spell them;
 * Nepali as the Ministry of Home Affairs' gazette notices write them. Spellings vary between
 * sources (see the README); these are the defaults, and an app may show its own.
 */
export const MONTHS_EN = ['Baisakh', 'Jestha', 'Asar', 'Shrawan', 'Bhadra', 'Asoj', 'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'] as const;
/** The months' names in Nepali, Baisakh first. */
export const MONTHS_NE = ['वैशाख', 'जेठ', 'असार', 'साउन', 'भदौ', 'असोज', 'कात्तिक', 'मङ्सिर', 'पुस', 'माघ', 'फागुन', 'चैत'] as const;

/** A month's name (1 is Baisakh) in English or Nepali. */
export function monthName(month: number, language: 'en' | 'ne'): string {
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new RangeError(`month ${month} is outside 1 to 12`);
  return (language === 'ne' ? MONTHS_NE : MONTHS_EN)[month - 1]!;
}
