/**
 * Vectors of a log in a table of Postgres, where pgvector finds the nearest by a graph on disk: for
 * vectors that do not fit in memory. The log stays the only source. The table can be dropped and
 * filled again, and only proposes records: each is read from the log and measured there.
 *
 * It holds vectors in the open and no redaction reaches it, so it takes a `Log` and no `SealedLog`.
 * There is none for JSON: one with Postgres's GIN index was no faster than the filters beside the tiles.
 *
 * @module
 */
import type { PgRunner } from '../kernel/engine.js';
import type { Log } from '../kernel/log.js';
import { type AsHeld, type Current } from './answer.js';
import { type Hit, type Metric } from './vectors.js';
/** The vectors of one length at one path of a concept. */
export interface VectorTable {
    /** Names the table, `pen_near_<name>`: small letters, digits and `_`. */
    readonly name: string;
    readonly concept: string;
    readonly path: string;
    readonly size: number;
    readonly metric?: Metric;
}
/**
 * The table, for a hand-written migration, in a schema on the connection's search path. The server
 * needs pgvector 0.8 or later, and the first statement a role that may add it. The last one makes the
 * graph: for a log that holds much already, run it after the first `follow`, which is far quicker.
 */
export declare function pgVectorSql(t: VectorTable): string[];
/**
 * Vectors of a plain `Log` copied into Postgres and searched there by pgvector's graph, for more of them than
 * fit in memory. The table can be made again from the log at any time.
 */
export declare class PgVectors {
    private readonly log;
    private readonly run;
    private readonly of;
    private readonly table;
    /** Names what fills the table, so rows made for other vectors are not taken for these. */
    private readonly what;
    /** The tiles already copied. */
    private seen;
    private cut;
    constructor(options: {
        readonly log: Log;
        readonly run: PgRunner;
        readonly table: VectorTable;
    });
    /**
     * Copies what the log has and the table lacks. Each tile is one statement, so it can stop halfway,
     * and several programs can do it at once. Every search does it first.
     */
    follow(): Promise<void>;
    /**
     * The `k` nearest, by the graph. It can miss one, as `nearest` can with `measure`, and finds no
     * vector with a number too large for 32 bits. The distances are measured here, in full. With `current`
     * it looks further until `k` are found that nothing supersedes.
     */
    nearest(q: {
        readonly to: ArrayLike<number>;
        readonly k: number;
    } & Pick<Current, 'current'>): Promise<AsHeld<Hit[]>>;
    /** The name of the records in the table when it has `size` rows, or `null` when it has more by now. */
    private cutAt;
}
