export interface NepCutoff {
    /** The author's log id on its topic. */
    readonly log: number;
    /** The last sequence number accepted on that log. */
    readonly seq: number;
}
export interface NepAuthorFields {
    /** A ULID, made where the row was signed. */
    readonly id: string;
    readonly kind: 'join' | 'retire';
    /** The device whose nep author this is. */
    readonly deviceId: string;
    /** The nep author, lowercase hex. */
    readonly author: string;
    readonly at: string;
    /** A retire's cutoffs, one per log; empty on a join. */
    readonly cutoffs: readonly NepCutoff[];
}
export interface NepAuthorRow extends NepAuthorFields {
    /** The account key the row is signed with, lowercase hex. */
    readonly accountKey: string;
    readonly signature: string;
}
/** A join or a retire, signed with the account's seed. */
export declare function signNepAuthorRow(accountSeed: Uint8Array, fields: NepAuthorFields): NepAuthorRow;
/** Whether a row is this account's, signed with its key, and well formed. Never throws. */
export declare function verifyNepAuthorRow(row: NepAuthorRow, accountKey: string): boolean;
/** One author as the list has it. */
export interface NepAuthor {
    readonly author: string;
    readonly deviceId: string;
    /** Whether a join names it. */
    readonly joined: boolean;
    /**
     * Null while no retire names it; otherwise each retire's cutoffs, kept apart so a log one
     * retire does not name has none accepted.
     */
    readonly retires: readonly (readonly NepCutoff[])[] | null;
}
/** The account's nep authors: the fold of its verified rows, the same in any order. */
export declare function foldNepAuthors(rows: readonly NepAuthorRow[], accountKey: string): ReadonlyMap<string, NepAuthor>;
/**
 * The cutoff for one log of a retired author: the minimum over its retires, a retire that does not
 * name the log counting as none accepted (-1). Null while the author is not retired.
 */
export declare function nepCutoff(author: NepAuthor, log: number): number | null;
/**
 * What a receiver does with a row from a topic: `land` it, let it `wait` for a join that may still
 * arrive, or `refuse` it as above its log's cutoff. A function of the list alone, so of the set of
 * rows, never of the order they came in.
 */
export declare function nepRowStanding(authors: ReadonlyMap<string, NepAuthor>, row: {
    readonly author: string;
    readonly log: number;
    readonly seq: number;
}): 'land' | 'wait' | 'refuse';
