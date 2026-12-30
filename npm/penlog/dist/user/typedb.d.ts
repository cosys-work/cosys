/**
 * TypeDB 3.15 or later as a graph that follows a log, over its HTTP interface. A record is an entity and
 * a link is a relation with two roles, so TypeDB's own queries work beside the ones here.
 *
 * Names go to it as parameters and never in the text of a query.
 *
 * @module
 */
import type { Fetch } from '../kernel/remote.js';
import { type Graph } from './graph.js';
/** What the database holds. */
export declare const TYPEDB_SCHEMA: string;
/** How to reach a TypeDB server. The password goes to that address alone, through the `fetch` given here. */
export interface TypeDbOptions {
    /** Where its HTTP interface is, such as `http://127.0.0.1:8000`. */
    readonly url: string;
    readonly database: string;
    readonly user: string;
    readonly password: string;
    readonly fetch: Fetch;
}
/** A graph with `create`, which makes the database and what it holds. It can be called again. */
export declare function typedbGraph(options: TypeDbOptions): Graph & {
    create(): Promise<void>;
};
