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
export declare const pairOf: (later: string, target: string) => string;
/** Pairs of a later record and one it names, by `pairOf`, that count for nothing. */
export type Void = ReadonlyMap<string, {
    readonly later: string;
    readonly target: string;
}>;
/**
 * Records with what points at them. Several `Held` share one: it is only ever added to, at its end, and each sees what was
 * there when it was made. A record's place says when it came, which is most often its canonical order too.
 */
interface Index {
    readonly all: Rec[];
    /** Places in `all`: of the closed ones, and by id and by the id that a ref names. */
    readonly closed: number[];
    readonly byId: Map<string, number>;
    readonly byTarget: Map<string, number[]>;
    /** Whether each came after those that are before it in canonical order. */
    inOrder: boolean;
}
/** A set of records, indexed for reads. It never changes: `with` gives another. */
export declare class Held {
    readonly schema: Schema;
    private readonly asOf;
    /** Those where an author behind the later record had no say over the other. */
    private readonly isVoid;
    private readonly index;
    private readonly size;
    /** For a concept whose records are ended at a request: the concept of that request. */
    private readonly asked;
    private readonly rowsOf;
    private opened;
    private seenOnce;
    private behindOnce;
    constructor(schema: Schema, records: readonly Rec[], asOf?: number, 
    /** Those where an author behind the later record had no say over the other. */
    isVoid?: Void, index?: Index);
    /**
     * These and others, none of them held here, for the cost of the others and of what is current. `isVoid` holds every pair that
     * was void here, and those that came with the others. `null` where it takes going through everything again: when others were
     * already added to these, or when a pair held here is void only now, since a record may then be current again.
     */
    with(others: readonly Rec[], isVoid?: Void): Held | null;
    /** Those that are open, in canonical order. */
    get records(): readonly Rec[];
    private open;
    private get closed();
    /** How many records an answer was read from. */
    get count(): number;
    /** The record at a place, the place of a record held here, and which of two places comes first in canonical order. */
    at(place: number): Rec;
    placeOf(r: Rec): number;
    order(a: number, b: number): number;
    private get;
    /** The records with a ref to this one, in canonical order. */
    private naming;
    /** The closed records among `seen`: whoever asks is told that the answer relies on what they say of themselves. */
    get behind(): string[];
    /** What an answer was read from: the open records, and the closed ones that replace, end or ask for the end of one. */
    get seen(): readonly Rec[];
    /** Found from the closed records and what names them, so that the open ones are not gone through. */
    private get behindIt();
    private findBehind;
    rows(m: Model): readonly Rec[];
    /** The rows that may pass a filter, in canonical order: all that do are among them. */
    among(m: Model, where: Where, live: boolean): readonly Rec[];
    private table;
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
/** The records of a concept that pass a filter, in canonical order: the current ones when `live`. */
export declare function matching(h: Held, m: Model, where: Where, live: boolean): readonly Rec[];
/** The answer to a read over the records held. `free` marks aggregates as bounds. */
export declare function evaluate(h: Held, r: ReadRequest, free: boolean): unknown;
export {};
