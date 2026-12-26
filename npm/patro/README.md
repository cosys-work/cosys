# @cosys/patro

Bikram Sambat (BS) dates in TypeScript, with no dependencies. It converts AD to BS and back for BS 1970 to 2090 (AD 1913-04-13 to 2034-04-13 or so), gives month and year lengths with how sure the table is of each year, names Nepal's fiscal year (from 1 Shrawan), and names the months in English and Nepali.

For a coding agent: [`skills/cosys-patro/SKILL.md`](skills/cosys-patro/SKILL.md) has short examples and the rules to keep.

Dates stay stored in AD; BS is a way of showing them. Outside the table it throws a `RangeError` rather than guessing.

```ts
import { bsToIso, isoToBs, fiscalYearOf, monthName, evidenceOf } from '@cosys/patro';

isoToBs('2026-04-14'); // { year: 2083, month: 1, day: 1 }
bsToIso({ year: 2082, month: 1, day: 1 }); // '2025-04-14'
fiscalYearOf(isoToBs('2026-11-05')).label; // '2083/84'
monthName(4, 'ne'); // 'साउन'
evidenceOf(2084); // 'projected'
```

## How sure the table is

BS month lengths are set each year by the calendar committee, so no formula gives them. Each year in the table carries its evidence:

| Evidence | Years | Meaning |
| --- | --- | --- |
| `verified` | 2080 to 2082 | Every month checked against the Ministry of Home Affairs' public-holiday notice in the Nepal Gazette (Vol. 72 No. 65, Vol. 73 No. 54, Vol. 74 No. 59). |
| `consensus` | the rest of 1970 to 2083 | Seven openly licensed tables agree. 2083 is here until the 2084 notice confirms its Chaitra (Vol. 75 No. 67 confirms the months before). |
| `disputed` | 1975, 1977, 1981, 1989, 1991, 1993, 1998, 2062 | At least one open table splits the year differently (the year's total always agrees), so a date inside the affected months may be a day off. |
| `projected` | 2084 to 2090 | No official calendar yet; the sources disagree. Corrected when the notices are published. |

Years after 2090 are not shipped: the sources do not agree on them.

## Sources and licences

- **The table** is copied, by a script and never by hand, from [medic/bikram-sambat](https://github.com/medic/bikram-sambat), `test-data/daysInMonth.json` at commit `aeaa7b88332384bddeea98c2445308d437966641` (npm `bikram-sambat@1.8.1`), licensed under the Apache License 2.0. Copyright the bikram-sambat contributors. Rows 2000 to 2090 are identical to [subeshb1/Nepali-Date](https://github.com/subeshb1/Nepali-Date) at `f14e0399` (MIT, Copyright (c) 2020 Subesh Bhandari).
- **The checks** read the Ministry of Home Affairs' notices at moha.gov.np (public-holidays for 2080 to 2083), and compared the open tables of dxillar/nepali-datetime (Apache-2.0), opensource-nepal/py-nepali (MIT), remotemerge/nepali-date-converter (MIT) and SandipGhimire/Nepali-Date-Library-NodeJS (MIT), on 2026-11-05.
- **Month names:** Nepali as the Ministry's gazette notices write them; English as commonly spelt in the Government's English notices. Spellings vary (Baishakh, Ashad, Paush...); an app may show its own.

This package is licensed under the Apache License 2.0 (`LICENSE`).
