---
name: cosys-patro
description: Convert and show Bikram Sambat (Nepali calendar) dates with @cosys/patro. Use when converting between AD and BS, naming Nepali months, finding month lengths or Nepal's fiscal year, or building a BS date picker.
---

# @cosys/patro

Store dates in AD, and use this to show and read them in Bikram Sambat (BS).

```ts
import {
  bsToIso,
  daysInMonth,
  evidenceOf,
  fiscalYearOf,
  isoToBs,
  isValidBs,
  monthName,
} from '@cosys/patro';

isoToBs('2026-04-14'); // => { year: 2083, month: 1, day: 1 }
bsToIso({ year: 2082, month: 1, day: 1 }); // => '2025-04-14'
monthName(4, 'en'); // => 'Shrawan'
monthName(4, 'ne'); // => 'साउन'
fiscalYearOf(isoToBs('2026-11-05')).label; // => '2083/84'
```

For a date picker, ask the table for each month's length and check what was typed:

```ts
daysInMonth(2083, 1); // => 31
isValidBs({ year: 2083, month: 1, day: 32 }); // => false
evidenceOf(2084); // => 'projected'
isoToBs('1900-01-01'); // throws RangeError
```

## Rules

- Months count from 1 (Baisakh) to 12 (Chaitra), where `Date` counts from 0.
- The input of `isoToBs` is a calendar day, `YYYY-MM-DD`. Cut it from local time in Nepal first: a UTC
  timestamp can name the day before.
- Never work out a month's length by a formula. The calendar is set year by year, and the table has it.
- BS 1970 to 2090 is covered. Outside it every function throws a `RangeError`, so check input first.
- `evidenceOf(year)` says how sure a year is. Show a date in a `projected` year as provisional.

More: [README](../../README.md).
