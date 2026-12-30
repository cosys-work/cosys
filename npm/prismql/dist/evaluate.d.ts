/**
 * What a read means: a pure function of a set of records. Every backend's answers come from here,
 * so two backends holding the same records give the same answer.
 *
 * @module
 */
import { type Rec } from '@cosys/meta';
import type { AggregateArgs, FindManyArgs, ReadRequest, Where } from './request.js';
import { type Model, type Relation, type Schema } from './schema.js';
/** A record as a read gives it: its columns and fields by name. */
export type Row = Readonly<Record<string, unknown>> & {
    readonly id: string;
};
/** An entry has a body; a retraction has none and is never a row. */
export declare const isRow: (r: Rec) => boolean;
/**
 * Whether this device cannot open a record, as one that was redacted. It has no entity then, and says nothing of what it held.
 * Its concept and refs stay readable, so what it replaced, ended or asked for stays so.
 */
export declare const isClosed: (r: Rec) => boolean;
/** A set of records, indexed for one read. */
export declare class Held {
    readonly schema: Schema;
    /** Those that are open. */
    readonly records: readonly Rec[];
    private readonly closed;
    private readonly byId;
    private readonly byTarget;
    /** For a concept whose records are ended at a request: the concept of that request. */
    private readonly asked;
    constructor(schema: Schema, records: readonly Rec[], asOf?: number);
    /** What an answer was read from: the open records, and the closed ones that replace, end or ask for the end of one. */
    get seen(): readonly Rec[];
    rows(m: Model): Rec[];
    /** The records that replace or end `r`. Only a record of its concept and entity can, or a closed one of its concept. */
    later(r: Rec, role: 'supersedes' | 'retracts'): string[];
    /** Whether what ends a record counts: at once, or when the request it answers is held, in whatever order the two came. */
    private isAsked;
    isLive(r: Rec): boolean;
    /** The records a relation leads to. A `many` relation hides replaced records when `live`. */
    related(r: Rec, rel: Relation, live: boolean): Rec[];
}
/** Whether a record passes a filter, given what is held. `live` leaves out related records that were replaced or ended. */
export declare function matches(h: Held, m: Model, r: Rec, w: Where, live: boolean): boolean;
/** A record as a row, its marks beside it when `marked`. */
export declare function rowOf(h: Held, m: Model, r: Rec, marked: boolean, live?: boolean, args?: Pick<FindManyArgs, 'select' | 'include'>): Row;
/**
 * Aggregates over records. A `free` one states only what no later record can take back: a count, a
 * sum of one sign, a greatest and a least are given as `atLeast` or `atMost`.
 */
export declare function aggregates(m: Model, rs: readonly Rec[], a: AggregateArgs, free: boolean): Record<string, unknown>;
/** The answer to a read over the records held. `free` marks aggregates as bounds. */
export declare function evaluate(h: Held, r: ReadRequest, free: boolean): unknown;
