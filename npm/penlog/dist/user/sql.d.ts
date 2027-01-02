/**
 * SQL over a log. A query is a view (MAVEN), and its plan says which kind before anything is read:
 *
 * - a free one is answered at once, and no later record takes the answer back. Its rows stay, and a
 *   count, least or greatest in them is a bound that moves one way;
 * - any other waits for a signed close, and says so. Asked for `asHeld`, it gives this device's
 *   answer and names the set of records it was read from; asked `under` a close that counts, it gives
 *   the exact answer over the records that close names.
 *
 * Any engine that makes and runs Substrait plans will do. `@cosys/datafusion` is one. If it can hold
 * columns, a tile's are handed over once and stay with it as long as the tile is in memory.
 *
 * @module
 */
import { type CommitmentBody, type HeldCut, type Schema } from '@cosys/prismql';
import { type Readable } from '../kernel/log.js';
import type { AsHeld, Settled } from './answer.js';
import { type Laid } from './columns.js';
import { Following } from './follow.js';
import type { Pieces } from './files.js';
import { type Verdict, type Way } from './plan.js';
import { type Derived } from './provenance.js';
import { type Cell, type Column, type Table } from './table.js';
import type { Hit } from './vectors.js';
type Tables = Readonly<Record<string, {
    readonly columns: readonly (readonly [string, Column['type']])[];
    readonly rows: readonly (readonly Cell[])[];
}>>;
/** One row of an answer, by the names of its columns. */
export type SqlRow = Readonly<Record<string, Cell>>;
/** Rows that an engine holds. What it is, is the engine's own affair. */
export type Batch = object;
export interface BatchPart {
    readonly batch: Batch;
    /** Which rows to read. Left out, all are. */
    readonly rows?: Uint32Array;
}
/** What runs the plans: the shape of `@cosys/datafusion`'s engine. */
export interface PlanEngine {
    runSubstrait?(tables: Tables, plan: Uint8Array): Promise<SqlRow[]>;
    produceSubstrait?(tables: Tables, sql: string): Promise<Uint8Array>;
    /** Takes columns in Arrow's layout, for any number of `runBatches`. */
    hold?(rows: number, columns: readonly Laid[]): Batch;
    /** As `runSubstrait`, over what it holds. A table has one batch at least. */
    runBatches?(tables: Readonly<Record<string, readonly BatchPart[]>>, plan: Uint8Array): Promise<SqlRow[]>;
}
/** What SQL is asked over: a log, an engine that runs the plans, and the tables a query may name. */
export interface SqlOptions {
    readonly log: Readable;
    readonly engine: PlanEngine;
    readonly tables: Readonly<Record<string, Table>>;
    /** Who may close each concept, for `under`. */
    readonly schema?: Schema;
    /** Where the pieces of large blocks are looked for, for a view of their cells. */
    readonly pieces?: Pieces | readonly Pieces[];
}
/**
 * What one question may add. Without any of these, a query whose answer could be taken back gives a deferral
 * and no rows.
 */
export interface AskOptions {
    /** Answer from the records held here, whatever the query, and name them. */
    readonly asHeld?: boolean;
    /** Answer from exactly the records that the close of this name covers. */
    readonly under?: string;
    /** Only records stamped at or before this. */
    readonly asOf?: number;
    /**
     * What a search found, as a table under a name of your choice, with the columns `id` and `distance`.
     * Read a distance with `cast(distance as double)`. One that is as held needs `asHeld`.
     */
    readonly given?: Readonly<Record<string, Settled<readonly Hit[]> | AsHeld<readonly Hit[]>>>;
}
/**
 * What a question gives: rows with how far they can be trusted to stay, what it waits for, or why it is
 * refused.
 */
export type SqlAnswer = {
    readonly kind: 'response';
    readonly standing: 'settled';
    readonly rows: readonly SqlRow[];
    /** For each column, which way it may still move. Empty under a close: nothing moves. */
    readonly ways: Readonly<Record<string, Way>>;
    /**
     * Redacted records of the tables this read for their content; it only grows. A row stays or came
     * from one of these, and a bound counts none of them.
     */
    readonly redacted: readonly string[];
    /** The same for records whose key moved to another owner and is not held here. */
    readonly moved: readonly string[];
    readonly under?: {
        readonly subject: string;
        readonly commitment: string;
    };
} | {
    readonly kind: 'response';
    readonly standing: 'as-held';
    readonly rows: readonly SqlRow[];
    /** The records read from the tables. What a given search read is named by its own cut. */
    readonly cut: HeldCut;
    readonly redacted: readonly string[];
    readonly moved: readonly string[];
} | {
    readonly kind: 'deferral';
    readonly needs: 'close';
    readonly why: string;
    readonly awaits: string;
    /** What a signer could commit to now, through PrismQL's engine over the same log. */
    readonly proposal: Extract<CommitmentBody, {
        kind: 'close';
    }>;
} | {
    readonly kind: 'deferral';
    readonly needs: 'records';
    readonly missing: readonly string[];
}
/** The records are held, and the keys that open these are not. */
 | {
    readonly kind: 'deferral';
    readonly needs: 'keys';
    readonly missing: readonly string[];
} | {
    readonly kind: 'refusal';
    readonly reason: string;
};
/** The records behind a row. */
export type Why = {
    readonly kind: 'response';
    /** Together they give the row, and without any one of them they do not. Others may give it too. */
    readonly records: readonly string[];
    /** Who wrote them. Whoever trusts these accepts the row. */
    readonly authors: readonly string[];
} | {
    readonly kind: 'refusal';
    readonly reason: string;
};
/**
 * SQL over the records of a log, as the tables you name. Each plan is judged before it runs, so an answer
 * always says whether a later record could take it back.
 */
export declare class Sql {
    private readonly o;
    /** For each plan, the last answer and the tiles it was read from. */
    private readonly answers;
    private readonly plans;
    private readonly shape;
    /** What the engine holds of each tile, by the table it is read as. It goes when the tile does. */
    private readonly batches;
    private readonly none;
    /** For each table of merged values, those of the last question. */
    private readonly values;
    /** Counts the times answers had to be forgotten. */
    private epoch;
    constructor(o: SqlOptions);
    /** Judges a query without reading a record. */
    judge(query: string | Uint8Array, given?: readonly string[]): Promise<Verdict>;
    /** Answers SQL, or a Substrait plan made elsewhere. Rows come in no order without an `order by`. */
    ask(query: string | Uint8Array, options?: AskOptions): Promise<SqlAnswer>;
    /**
     * Follows a free question: each `next()` gives the rows that came or moved since the one before. For a
     * selection, a join and most totals it reads only the new records with the tables they are joined to.
     * Refused as an error for a question that has to be closed, since its rows can be taken back.
     */
    follow(query: string | Uint8Array): Promise<Following>;
    /** The tables a free question reads for what their records say. */
    private contentOf;
    /**
     * The records behind one row of a settled answer: a least set that gives the row by itself. A row with a
     * bound, such as a count, needs as many as the bound says, and more than `most` (100) are refused. The
     * question is asked again for every few records it finds, so ask this of a row and not of each one.
     */
    why(query: string | Uint8Array, row: SqlRow, options?: Pick<AskOptions, 'asOf' | 'given'> & {
        readonly most?: number;
    }): Promise<Why>;
    /**
     * Every way to derive each row of a settled answer: its provenance, which `readAs` reads through any semiring. The engine
     * finds them all at once, by a plan that passes the ids of the records along (`marked`).
     *
     * `where` asks for the rows that hold these values, in columns that are no total. More than `most` (1,000) ways are refused. So is a
     * condition on a total, such as `having count(*) >= 3`: `why` takes those. What a search found names no record here.
     */
    derive(query: string | Uint8Array, options?: Pick<AskOptions, 'asOf' | 'given'> & {
        readonly where?: SqlRow;
        readonly most?: number;
    }): Promise<Derived | {
        readonly kind: 'refusal';
        readonly reason: string;
    }>;
    /** Whether a redaction takes something from what is read here, if only how many rows there are. */
    private readsContent;
    /** Whether a redaction leaves this column: the record's own fields, but for its entity. */
    private isKept;
    private planOf;
    /** A table's columns. Marked, it has one more, with the id of the record. */
    private columnsOf;
    private tableOf;
    private batchOf;
    private batchesOf;
    private run;
    /** What each entity in these parts comes to, for a table that asks for it. */
    private valuesOf;
    /** The tiles each table needs. Bounds the plan puts on a packed number leave tiles out unread. */
    private held;
    /** Leaves in each table that asks for it only the latest versions, by what `all` supersedes. */
    private latest;
    /**
     * Tiles never change, so the answer over those asked about before is kept, and only the rest are read. The
     * plan runs once over all that is new, since starting it takes longer than reading a tile.
     */
    private byNewTiles;
    /**
     * Gets ready for the first question, so that nobody waits for it: loads the engine, which can take half
     * a second from a cold disk, and reads the tables into memory. Call it when the app opens.
     */
    ready(): Promise<void>;
    private conceptsOf;
    /** What a close of these tables covers. PrismQL calls a concept by its name in the schema. */
    private scopeOf;
    private defer;
    private under;
}
export {};
