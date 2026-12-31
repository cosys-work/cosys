/**
 * A question that is followed: each time, only what came since. An answer that only grows needs nothing
 * taken back, so a reader adds the new rows to those it has. Where every row comes from one row of each table,
 * those are the plan's answer over the new records of one table and what is held of the others, for each table in
 * turn. It is the plan itself that runs, over fewer rows.
 *
 * @module
 */
import type { Lost, Part, Readable } from '../kernel/log.js';
import type { Settled } from './answer.js';
import type { Join, Verdict } from './plan.js';
import type { SqlRow } from './sql.js';
type Held = ReadonlyMap<string, readonly Part[]>;
/** What came since the last time. */
export interface Came extends Lost {
    /**
     * `true` the first time, when content was taken away, and where the change cannot be told from the rest:
     * drop the rows of before, and take these as all there are.
     */
    readonly anew: boolean;
    /** The new rows. One with a bound that moved takes the place of the row with the same `keys`. */
    readonly rows: readonly SqlRow[];
    /** For totals, the columns that tell one row from another; none when there is only one row. */
    readonly keys: readonly string[] | null;
}
/** @internal */
export interface Follows {
    readonly verdict: Extract<Verdict, {
        standing: 'free';
    }>;
    /** Changes when content that was read is no longer to be kept. */
    epoch(): number;
    held(): Promise<Held>;
    lost(held: Held): Lost;
    run(parts: Held): Promise<readonly SqlRow[]>;
}
/** A question that is asked again and again, and gives only what came since. `Sql.follow` makes one. */
export declare class Following {
    private readonly o;
    private seen;
    private last;
    /** @internal */
    constructor(o: Follows);
    /** The rows that came or moved since the last call, and all of them the first time. */
    next(): Promise<Came>;
    private step;
    private keys;
    private answer;
}
/** What came since the last time, by a reader outside SQL. */
export type Newly<T> = Settled<T> & {
    /** `true` the first time and when content was taken away: drop what came before, and take this as all there is. */
    readonly anew: boolean;
};
/**
 * Follows a settled reader of one concept, such as a series that is being recorded: it is given a log that
 * holds only the records it was not given before. `streamed(log, (fresh) => points(fresh, q))` gives the new
 * points each time.
 */
export declare function streamed<T>(log: Readable, read: (fresh: Readable) => Promise<Settled<T>>): {
    next(): Promise<Newly<T>>;
};
/** Totals of some of the rows each, as one, or `null` where they have to be worked out from the rows. */
export declare function joined(shares: readonly (readonly SqlRow[])[], columns: readonly (readonly [string, Join])[]): SqlRow[] | null;
export {};
