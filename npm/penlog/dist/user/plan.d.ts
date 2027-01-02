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
export type Field = {
    readonly no: number;
    readonly bytes: Uint8Array | null;
    readonly int: bigint;
};
export declare class NotFree extends Error {
}
export declare const no: (why: string) => never;
export declare function fields(b: Uint8Array): Field[];
/** A message whose every field is one of `known`; a field not known may change what it means. */
export declare class Message {
    readonly all: readonly Field[];
    constructor(bytes: Uint8Array, what: string, known: readonly number[]);
    many(n: number): Uint8Array[];
    maybe(n: number): Uint8Array | undefined;
    one(n: number, what: string): Uint8Array;
    int(n: number): number;
    /** Repeated whole numbers, packed or not. */
    ints(n: number): number[];
}
export declare const text: (b: Uint8Array) => string;
type Functions = ReadonlyMap<number, string>;
/** The column a plain field reference names. */
export declare function fieldOf(selection: Uint8Array): number;
/** The column that an expression is, or `null` when it is anything more. */
export declare function plainColumn(expr: Uint8Array): number | null;
/** The functions a plan names, by the numbers it calls them by. */
export declare const functionsOf: (plan: Message) => Functions;
/** Judges a Substrait plan's bytes. */
export declare function judge(plan: Uint8Array): Verdict;
export {};
