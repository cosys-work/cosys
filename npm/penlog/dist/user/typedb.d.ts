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
export declare const TYPEDB_SCHEMA = "define\nattribute pen_id, value string;\nattribute pen_kind, value string;\nattribute pen_role, value string;\nattribute pen_tile, value string;\nentity pen_record, owns pen_id @key, owns pen_kind, plays pen_link:source, plays pen_link:target;\nentity pen_taken, owns pen_tile @key;\nrelation pen_link, relates source, relates target, owns pen_role;";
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
