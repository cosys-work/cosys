/**
 * Which queries only grow. SQL arrives here as a Substrait plan, whoever wrote it, and is judged
 * operator by operator (Complete CALM): a plan built from selection, projection, join, union and
 * distinct is a natural transformation from sets of records to sets of rows that keeps inclusion, so
 * no later record takes a row back. A count, a least or a greatest only moves one way, so it is a
 * bound. Everything else depends on a record that is not there, and needs a signed close.
 *
 * The judge fails closed: an operator, field, function or expression not listed here is not free.
 *
 * @module
 */
/** How a column may change as records arrive: not at all, only up, or only down. */
export type Way = 'fixed' | 'up' | 'down';
/** Counts are added up, and of the greatest or least the greatest or least is kept. */
export type Join = 'key' | 'sum' | 'max' | 'min';
/** What `judge` says of a plan: that its answer only grows, or that it needs a close, and why. */
export type Verdict = {
    readonly standing: 'free';
    /** One for each column of the answer, with its name where the plan gives one. */
    readonly columns: readonly {
        readonly name: string;
        readonly way: Way;
    }[];
    readonly reads: readonly Read[];
    /** Each row comes from one row of one table, so tiles can be answered one by one. */
    readonly perTile: boolean;
    /**
     * No row comes from two rows of one table, and each comes from one of every table: a selection, a
     * projection or a join. So what new records add is the same plan over them and the rest of the tables.
     */
    readonly linear: boolean;
    /**
     * Set for totals of such rows: how each column of the totals of some of the rows is joined into the
     * whole. Rows with the same keys become one.
     */
    readonly totals: readonly Join[] | null;
} | {
    readonly standing: 'close';
    readonly why: string;
    readonly tables: readonly string[];
};
/** What a plan reads of one table. */
export interface Read {
    readonly table: string;
    /** Every column the plan reads of it, for a condition or for the answer. */
    readonly columns: readonly string[];
    /** Whole-number bounds the plan puts on a column it reads: tiles outside them hold no answer. */
    readonly bounds: Readonly<Record<string, readonly [low: number | null, high: number | null]>>;
}
/** Judges a Substrait plan's bytes. */
export declare function judge(plan: Uint8Array): Verdict;
