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
/**
 * Whether a request asks for a record to be ended: it lists the record, or it asks for everything about its entity and was
 * not made before the record. One that says both or neither asks for nothing.
 */
export declare function asksFor(request: Rec, r: Rec): boolean;
/** A later record and one that it replaces or ends. */
export declare const pairOf: (x: Rec, target: string) => string;
/** A set of records, indexed for one read. */
export declare class Held {
    readonly schema: Schema;
    /** Pairs of a later record and one it names, where an author behind the first had no say over the second. */
    private readonly isVoid;
    /** Those that are open. */
    readonly records: readonly Rec[];
    private readonly closed;
    private readonly byId;
    private readonly byTarget;
    /** For a concept whose records are ended at a request: the concept of that request. */
    private readonly asked;
    constructor(schema: Schema, records: readonly Rec[], asOf?: number, 
    /** Pairs of a later record and one it names, where an author behind the first had no say over the second. */
    isVoid?: ReadonlySet<string>);
    /** The closed records among `seen`: whoever asks is told that the answer relies on what they say of themselves. */
    get behind(): string[];
    /** What an answer was read from: the open records, and the closed ones that replace, end or ask for the end of one. */
    get seen(): readonly Rec[];
    rows(m: Model): Rec[];
    /** The records that replace or end `r`. Only a record of its concept and entity can, or a closed one of its concept. */
    later(r: Rec, role: 'supersedes' | 'retracts'): string[];
    /** Whether `x`, which ends `r`, counts: at once, or when it answers a held request for `r`, in whatever order the two came. */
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
