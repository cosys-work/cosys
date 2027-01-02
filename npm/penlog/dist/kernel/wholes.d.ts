/**
 * Versions that hold only what changed (`diff.ts`), made whole again. A log does this where it opens a tile, so whoever
 * reads the log finds whole versions and need not know of diffs.
 *
 * @module
 */
import { type Rec } from '@cosys/meta';
/**
 * The concept of a version written whole by itself, when what it was made of is about to go. It is no version: it
 * says what one read as, which then stays readable, and so do those after it. A log writes it when it redacts or moves.
 */
export declare const WHOLE_VERSION = "whole-version@1";
/** The role that points from it to that version. */
export declare const WHOLE_OF = "whole-of";
/** What a version read as, and the record that says so. */
export interface Copied {
    readonly id: string;
    readonly body: Rec['body'];
}
/** A version made whole, with what it took. */
export interface Whole {
    readonly body: Rec['body'];
    /** The ids it was made from, the whole one first and its own last. */
    readonly chain: readonly string[];
    /** Bytes of the diffs among them. */
    readonly bytes: number;
}
/** Why a record cannot be read here, as a tile groups its closed rows. */
export type Shut = 'sealed' | 'redacted' | 'moved' | 'invalid';
/** A version that is held and cannot be made whole here. It is shut as what it was made of is. */
export interface Unmade {
    readonly why: string;
    readonly as: Shut;
    /** The moves that closed what it was made of. */
    readonly by: unknown;
    /** The version that is missing or closed, or the one itself when what it says does not fit. */
    readonly base: string;
    /** The ids that were looked at, its own last. */
    readonly chain: readonly string[];
}
/** What is held of a record as it was written: itself, or how it is shut. */
export type AsWritten = Rec | {
    readonly as: Shut;
    readonly by: unknown;
};
/** The version that a diff is of: the first that it takes the place of. */
export declare const baseOf: (r: Pick<Rec, "refs">) => string | undefined;
/** Makes versions whole, in one log. */
export declare class Wholes {
    /** The records with these ids as they were written, for those that are held. */
    private readonly written;
    /** What a whole body of each concept that takes diffs has to be. */
    private readonly read;
    /** What is held whole of these versions, for those whose base is gone. */
    private readonly copied;
    private readonly kept;
    /** Those that were held to the schema of their kind, with what it read of them. */
    private readonly checked;
    constructor(
    /** The records with these ids as they were written, for those that are held. */
    written: (ids: readonly string[]) => Promise<ReadonlyMap<string, AsWritten>>, 
    /** What a whole body of each concept that takes diffs has to be. */
    read: ReadonlyMap<string, (body: unknown) => unknown>, 
    /** What is held whole of these versions, for those whose base is gone. */
    copied: (versions: readonly Rec[]) => Promise<ReadonlyMap<string, Copied>>);
    /** Whether the versions of a concept may be diffs. */
    takes(concept: string): boolean;
    get concepts(): readonly string[];
    /** A key came or went, so what was made before may be wrong now. */
    forget(): void;
    /** Each of these whole, or why it is not. What they were made from is read as well. */
    of(records: readonly Rec[]): Promise<ReadonlyMap<string, Whole | Unmade>>;
    private asRead;
    /** Goes down to what is whole and then up again, without calling itself: a chain from elsewhere may be of any length. */
    private make;
    private step;
}
