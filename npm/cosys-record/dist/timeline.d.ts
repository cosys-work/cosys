/**
 * The timeline's clock and order (ADR-35 §2, ADR-03 §B as amended; PLAN M51-5).
 *
 * **The stamp is the row's id.** Every row already carries a ULID, signed with the row, whose first
 * ten characters are a time in milliseconds. A row's place on the timeline is that time, then the
 * device that wrote it, then the id: two computers that hold the same rows put them in the same
 * order, whenever and however each row arrived.
 *
 * **The clock is a hybrid logical clock folded into that time.** A new row's time is the wall clock,
 * or just past the latest row this computer already holds if that is later. So a row is placed
 * after everything its writer had seen when it wrote it, a computer whose clock is behind writes
 * after the rows it has heard from the others (the receive rule), and one device's ids only ever
 * move forward, which the per-device cursors of the sync rely on. Where Kulkarni's clock keeps a
 * counter beside the wall time, this moves the time on by one millisecond, which keeps the order
 * and needs no field the older versions do not know: a payload with a field added is refused by a
 * phone on an older version, because the payload schemas are strict, and an id is not.
 *
 * **A clock far ahead is not followed.** A row from another device stamped more than
 * `ROW_CLOCK_MAX_AHEAD_MS` past this computer's wall clock (a phone set to the wrong year) still
 * takes its place by its own time, but does not drag every later row here forward with it. This
 * computer's own rows are always followed, so its ids never go back.
 *
 * Pure: the caller reads the latest ids it holds and passes them in.
 *
 * @module
 */
/** How far past this computer's clock another device's row may be and still move the clock on. */
export declare const ROW_CLOCK_MAX_AHEAD_MS: number;
/** The time in a ULID's first ten characters, or null for anything that is not one. */
export declare function rowIdTime(id: string | null | undefined): number | null;
/**
 * The greatest id at `time`: every id whose time is at or before it compares at or below this as
 * text, so a query can ask for the latest row no later than a time.
 */
export declare function lastIdAt(time: number): string;
export interface RowClockInput {
    /** This computer's wall clock, in milliseconds. */
    readonly now: number;
    /** The latest id this device wrote, or null. */
    readonly own: string | null;
    /** The latest id another device wrote that this computer holds, or null. */
    readonly others: string | null;
    /**
     * A time this device has told another it will not stamp at or before again (ADR-35 §3: the clock a
     * desk is heard at is a promise), or null.
     */
    readonly floor?: number | null;
    readonly maxAheadMs?: number;
}
/** The time to give a new row's id (`ulid(time)`): the wall clock, or just past what is held. */
export declare function nextRowTime({ now, own, others, floor, maxAheadMs }: RowClockInput): number;
/** What the timeline orders a row by. */
export interface TimelineRow {
    readonly id: string;
    readonly deviceId: string;
}
/**
 * Negative, zero or positive as `a` comes before, with, or after `b` on the timeline: by the time
 * in its id, then by device, then by id. A row from before the clock orders the same way, by its
 * id's time, so the old rows and the new are on one timeline with no migration.
 */
export declare function compareTimeline(a: TimelineRow, b: TimelineRow): number;
/** The rows in timeline order, as a new array. */
export declare function timelineOrder<T extends TimelineRow>(rows: readonly T[]): T[];
