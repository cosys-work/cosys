/**
 * The pen-only log (ADR-37 §15, call T1; AGENTS.md rule 3 for every schema).
 *
 * A `PenLog` has no way to change or remove a record: `append` and `merge` are its only writes, and
 * both return a new log that holds every record the old one held. Merging is set union by id, so it
 * is commutative, associative and idempotent (a join), and two logs merged in any order agree.
 *
 * `penGuard` is the same rule for a SQL store: it refuses a statement that would overwrite or delete.
 *
 * @module
 */
import type { Rec } from './macer.js';
/**
 * A log written in pen: records are added and never changed or removed. Every write returns a new
 * log that holds every record the old one held.
 */
export declare class PenLog<B = unknown> {
    private byId;
    /** The records in canonical order, sorted once: a fold reads the same log many times. */
    private sorted;
    /**
     * A log a door takes a batch into. It is the only log whose `append` writes in place, so taking
     * a thousand records does not copy the map a thousand times; it is never handed out.
     */
    private editable;
    private constructor();
    static empty<B = unknown>(): PenLog<B>;
    static of<B>(records: Iterable<Rec<B>>): PenLog<B>;
    /**
     * A log a door takes a batch into: `append` adds in place, so each record of a set is checked
     * against what came before it without copying the held map per record. Its caller must not keep
     * or share it, and no log it was made from changes.
     */
    static editable<B>(records?: Iterable<Rec<B>>): PenLog<B>;
    /** Adds a record. A record already held (same id) is a no-op; a different record under a held id is refused. */
    append(r: Rec<B>): PenLog<B>;
    /**
     * Adds each record, one pass and one copy: the held map is copied the first time a record is
     * new, and every later one goes into that copy. Building a log of n records is therefore O(n),
     * where appending one at a time copies the map n times (2026-12-15, a read path measured at
     * 2.27 s for 8,000 records). A record already held is a no-op, and a different record under a
     * held id is refused, as `append` does it.
     */
    appendAll(records: Iterable<Rec<B>>): PenLog<B>;
    /**
     * A read-only copy that does not see later writes to this log: a caller can hold it while the
     * log goes on growing. For an editable log the map is copied; an ordinary log needs no copy.
     */
    snapshot(): PenLog<B>;
    /** Set union by id: the join of two logs. */
    merge(other: PenLog<B>): PenLog<B>;
    has(id: string): boolean;
    get(id: string): Rec<B> | undefined;
    get size(): number;
    /** Every record, in a canonical order (stamp, then id), so a fold over it is deterministic. */
    records(): Rec<B>[];
    /** True when every record of this log is in `other`: log growth, `L ⊆ L′`. */
    within(other: PenLog<B>): boolean;
    /** The cut as of record time `t` (ADR-37 §14): the records stamped at or before `t`. */
    asOf(t: number): PenLog<B>;
}
/** Thrown when a write would put a different record under an id the log already holds. */
export declare class PenError extends Error {
    readonly name = "PenError";
}
/** Stamp, then id: the order every fold in this SDK reads in. */
export declare const canonical: (a: Rec, b: Rec) => number;
/**
 * The pen rule for a SQL store: refuses `UPDATE`, `DELETE`, `REPLACE` and `INSERT OR REPLACE`
 * (and `UPSERT`'s `ON CONFLICT ... DO UPDATE`) on any table not listed as exempt. Comments and string
 * literals are stripped before the check, so a word inside them does not trip it.
 * Returns the reason it refuses, or `null`.
 */
export declare function penGuard(sql: string, exempt?: readonly string[]): string | null;
