/**
 * Queries over the tables of the tests, by whether a later record can take an answer back. Their
 * plans, as DataFusion makes them, are in `plans.json`; `node live/plans.mjs` writes it again.
 */
import type { Table } from './table.js';
export declare const TABLES: Readonly<Record<string, Table>>;
/** Tables whose rows are parts of a record. */
export declare const VIEWS: Readonly<Record<string, Table>>;
/** Asked of those, and all free. */
export declare const VIEWED: readonly ["select at, level from points where at >= 6 and at <= 10", "select unit, count(*) c, max(level) high from points group by unit", "select x, max(heat) high from cells where y = 3 and x < 5 group by x", "select target from links where role = 'about'", "select count(*) c from points"];
export declare const FREE: readonly string[];
export declare const NOT_FREE: readonly string[];
/** Plans that read the same each time they are run, and differ each time they are made. */
export declare const CLOCKED: readonly string[];
/** Queries that also read `hits`, a table made from what a search found. */
export declare const GIVEN: readonly string[];
