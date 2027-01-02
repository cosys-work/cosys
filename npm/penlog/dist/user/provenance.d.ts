/**
 * Where the rows of an answer come from, and what that says of them. A row has one way or more to be derived, and each way is
 * the records that were joined to make it. Written with `+` between the ways and `·` between the records of each, that is the
 * row's provenance polynomial (Green, Karvounarakis and Tannen, 2007): `r1·s1 + r2·s1`.
 *
 * A semiring reads it. Each record is given a value, `times` joins those of one way, and `plus` joins the ways. A question that
 * is free asks nothing else of its rows, so reading the polynomial gives what the question would have given over records that carried those
 * values from the start. So a question is asked once, and its answer is read as a count, a cost, whom it rests on, or whether you trust it.
 *
 * @module
 */
import type { Lost } from '../kernel/log.js';
import { type Unital } from './arrays.js';
import type { Marked } from './marked.js';
import type { SqlRow } from './sql.js';
/** A record that an answer rests on, as far as its tile names it. */
export interface Origin {
    readonly id: string;
    readonly concept: string;
    readonly author: string;
    readonly stamp: number;
}
/** One way to derive a row. */
export interface Derivation {
    /** The records joined to make it, in order. One that was joined to itself stands here twice. */
    readonly records: readonly string[];
    /** How many times this way gives the row. More than one only where a record has several rows. */
    readonly times: number;
    /** What it adds to each total of the row. */
    readonly adds: SqlRow;
}
export interface DerivedRow {
    /** The row. Rows that are alike are one. */
    readonly row: SqlRow;
    /** All of them, and never none. In one order on every device. */
    readonly ways: readonly Derivation[];
}
/** Every row of a settled answer with every way to derive it. Later records add rows and ways, and take none back. */
export interface Derived extends Lost {
    readonly kind: 'response';
    readonly standing: 'settled';
    readonly rows: readonly DerivedRow[];
    /** What the ways name, by id. */
    readonly sources: ReadonlyMap<string, Origin>;
    /** The columns that are totals. */
    readonly totals: readonly string[];
}
/** What to read provenance as: the value of a record, and how values are joined. */
export interface Reading<T> {
    readonly ring: Unital<T>;
    readonly of: (record: Origin) => T;
}
/** The rows of a marked plan, with those that are alike made one. */
export declare function gathered(rows: readonly SqlRow[], { columns, marks, groups }: Omit<Marked, 'plan'>): DerivedRow[];
/** What each row is worth, in the order of `rows`. It says so of the row being there. Totals stay those of all its ways. */
export declare function readAs<T>(from: Derived, { ring, of }: Reading<T>): {
    readonly row: SqlRow;
    readonly worth: T;
}[];
/** In how many ways a row is derived. */
export declare const COUNTED: Reading<number>;
/** Each least set of records that gives the row by itself. */
export declare const SETS: Reading<readonly (readonly string[])[]>;
/** Whether someone finds the row who takes only what these authors wrote. `writtenBy` says the same of a question asked again. */
export declare const trusting: (authors: Iterable<string>) => Reading<boolean>;
/** Of levels from the most open to the most closed: both at once need the more closed one, and a choice only the more open. `null` is closed to all. */
export declare function levels<L extends string>(order: readonly L[]): Unital<L | null>;
/**
 * The level each row has by its records: that of the most closed one it needs. With several ways to derive a row, the most open of them
 * counts, since it gives the row by itself. A row with a total needs all of its ways. This only says so, and keeps nobody from reading the row.
 */
export declare function levelOf<L extends string>(from: Derived, order: readonly L[], of: (record: Origin) => L): {
    readonly row: SqlRow;
    readonly level: L;
}[];
