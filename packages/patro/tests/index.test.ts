import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  bsToIso,
  daysInMonth,
  daysInYear,
  evidenceOf,
  FIRST_AD,
  FIRST_YEAR,
  fiscalYearOf,
  isoToBs,
  LAST_AD,
  LAST_YEAR,
  monthName,
  toAd,
  toBs,
} from '../src/index.ts';
import { YEARS } from '../src/table.ts';

/**
 * The anchors are the Ministry of Home Affairs' public-holiday notices in the Nepal Gazette (Vol. 72
 * No. 65 for 2080, Vol. 73 No. 54 for 2081, Vol. 74 No. 59 for 2082, Vol. 75 No. 67 for 2083), each
 * naming the weekday of 1 Baisakh, read on 2026-11-05.
 */
describe('@cosys/patro (PLAN M39-1)', () => {
  it('puts each New Year where the gazette notices put it', () => {
    expect(bsToIso({ year: 2080, month: 1, day: 1 })).toBe('2023-04-14');
    expect(bsToIso({ year: 2081, month: 1, day: 1 })).toBe('2024-04-13');
    expect(bsToIso({ year: 2082, month: 1, day: 1 })).toBe('2025-04-14');
    expect(bsToIso({ year: 2083, month: 1, day: 1 })).toBe('2026-04-14');
    expect(bsToIso({ year: 2000, month: 1, day: 1 })).toBe('1943-04-14');
    // Weekdays as the notices state them: 2082 a Monday, 2083 a Tuesday.
    expect(new Date('2025-04-14T00:00:00Z').getUTCDay()).toBe(1);
    expect(new Date('2026-04-14T00:00:00Z').getUTCDay()).toBe(2);
  });

  it('agrees with a holiday the 2083 notice dates in both calendars: Asoj 31 is 2026-10-17', () => {
    expect(isoToBs('2026-10-17')).toEqual({ year: 2083, month: 6, day: 31 });
  });

  it('carries every day from AD to BS and back, across the whole table', () => {
    let at = Date.UTC(FIRST_AD.year, FIRST_AD.month - 1, FIRST_AD.day);
    const end = Date.UTC(LAST_AD.year, LAST_AD.month - 1, LAST_AD.day);
    let previous = { year: FIRST_YEAR, month: 1, day: 0 };
    let days = 0;
    for (; at <= end; at += 86_400_000) {
      const d = new Date(at);
      const ad = { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
      const bs = toBs(ad);
      expect(toAd(bs)).toEqual(ad);
      // Each AD day is the BS day after the one before.
      const next = previous.day < (previous.day === 0 ? 1 : daysInMonth(previous.year, previous.month)) ? { ...previous, day: previous.day + 1 } : previous.month < 12 ? { year: previous.year, month: previous.month + 1, day: 1 } : { year: previous.year + 1, month: 1, day: 1 };
      expect(bs).toEqual(next);
      previous = bs;
      days += 1;
    }
    expect(days).toBe(YEARS.reduce((sum, [, months]) => sum + months.reduce((a, b) => a + b, 0), 0));
  });

  it('has twelve months of 29 to 32 days, and years of 365 or 366 days', () => {
    for (const [year, months] of YEARS) {
      expect(months).toHaveLength(12);
      for (const days of months) expect(days).toBeGreaterThanOrEqual(29), expect(days).toBeLessThanOrEqual(32);
      expect([365, 366]).toContain(daysInYear(year));
    }
  });

  it('says how sure it is of each year', () => {
    expect(evidenceOf(2082)).toBe('verified');
    expect(evidenceOf(2083)).toBe('consensus');
    expect(evidenceOf(2062)).toBe('disputed');
    expect(evidenceOf(2084)).toBe('projected');
  });

  it('refuses what is outside the table rather than guessing', () => {
    expect(() => toAd({ year: FIRST_YEAR - 1, month: 1, day: 1 })).toThrow(RangeError);
    expect(() => toAd({ year: LAST_YEAR + 1, month: 1, day: 1 })).toThrow(RangeError);
    expect(() => toAd({ year: 2082, month: 2, day: 32 })).toThrow(RangeError);
    expect(() => toBs({ year: 2025, month: 2, day: 30 })).toThrow(RangeError);
    expect(() => isoToBs('1913-04-12')).toThrow(RangeError);
  });

  it('names the fiscal year from 1 Shrawan', () => {
    expect(fiscalYearOf({ year: 2082, month: 4, day: 1 })).toMatchObject({ first: 2082, label: '2082/83' });
    expect(fiscalYearOf({ year: 2083, month: 3, day: 10 })).toMatchObject({ first: 2082, label: '2082/83' });
    const year = fiscalYearOf(isoToBs('2026-11-05'));
    expect(year.label).toBe('2083/84');
    expect(year.startsOn).toBe(bsToIso({ year: 2083, month: 4, day: 1 }));
    expect(fiscalYearOf({ year: 2099 - 9, month: 5, day: 1 }).endsOn).toBeNull();
  });

  it('names the months in English and Nepali', () => {
    expect(monthName(4, 'en')).toBe('Shrawan');
    expect(monthName(12, 'ne')).toBe('चैत');
    expect(() => monthName(13, 'en')).toThrow(RangeError);
  });

  it('round-trips any BS date (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: FIRST_YEAR, max: LAST_YEAR }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 32 }), (year, month, day) => {
        fc.pre(day <= daysInMonth(year, month));
        const bs = { year, month, day };
        expect(toBs(toAd(bs))).toEqual(bs);
      }),
    );
  });

  it('keeps order: a later AD day is a later BS day (property)', () => {
    const first = Date.UTC(FIRST_AD.year, FIRST_AD.month - 1, FIRST_AD.day);
    const span = Math.round((Date.UTC(LAST_AD.year, LAST_AD.month - 1, LAST_AD.day) - first) / 86_400_000);
    const ad = (offset: number) => {
      const d = new Date(first + offset * 86_400_000);
      return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
    };
    const key = (bs: { year: number; month: number; day: number }) => bs.year * 10_000 + bs.month * 100 + bs.day;
    fc.assert(
      fc.property(fc.integer({ min: 0, max: span - 1 }), (offset) => {
        expect(key(toBs(ad(offset + 1)))).toBeGreaterThan(key(toBs(ad(offset))));
      }),
    );
  });
});
