/**
 * Month lengths of Bikram Sambat years 1970 to 2090, copied verbatim from medic/bikram-sambat
 * (`test-data/daysInMonth.json` at commit aeaa7b88332384bddeea98c2445308d437966641, npm
 * `bikram-sambat@1.8.1`, Apache-2.0; see this package's README for the notice). Rows 2000 to 2090
 * are identical to subeshb1/Nepali-Date (`src/date-config.ts` at f14e0399, MIT).
 *
 * **Generated, not typed:** `scripts/` in the M39 work read the source files and wrote this table;
 * nothing here is recalled or reconstructed. Each year carries its evidence:
 *
 * - `verified`: every month checked against the Ministry of Home Affairs' public-holiday notice in
 *   the Nepal Gazette for that year (2080 to 2082; the Saturdays the notice lists fix each month).
 * - `consensus`: every openly licensed table read on 2026-11-05 agrees (seven tables), but no
 *   official notice was checked; 2083 is here because its Chaitra waits on the 2084 notice.
 * - `disputed`: at least one openly licensed table gives another split of the same year (the year's
 *   total agrees in every case), so dates inside the affected months may be a day off.
 * - `projected`: 2084 on. No official calendar is approved yet and the tables disagree; these rows
 *   are this source's projection and will be corrected when the notices are published.
 *
 * Years before 1970 and after 2090 are not shipped: the sources do not agree on 2091 to 2100.
 */
export type Evidence = 'verified' | 'consensus' | 'disputed' | 'projected';
/** The first BS year in the table. */
export declare const FIRST_YEAR = 1970;
/** The last BS year in the table. */
export declare const LAST_YEAR = 2090;
/** BS 1970-01-01 is AD 1913-04-13 (the source's anchor; BS 2000-01-01 is then AD 1943-04-14). */
export declare const ANCHOR_AD: {
    readonly year: 1913;
    readonly month: 4;
    readonly day: 13;
};
export declare const YEARS: readonly (readonly [year: number, months: readonly number[], evidence: Evidence])[];
