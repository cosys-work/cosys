/**
 * Local-time helpers: a timestamp carrying the device's UTC offset, and the local calendar day.
 *
 * @module
 */
/**
 * ISO 8601 with the device's UTC offset, e.g. 2026-09-15T08:30:00.000+05:45.
 *
 * ADR-02 §3: clock skew is tolerated and the offset is kept, because a Nepal-time log
 * read on a phone that travelled must still show the time the patient experienced.
 */
export declare function isoWithOffset(date?: Date): string;
/** Local calendar day, YYYY-MM-DD. The finest granularity ADR-12 telemetry may use. */
export declare function localDay(date?: Date): string;
