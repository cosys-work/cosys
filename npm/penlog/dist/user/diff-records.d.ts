/**
 * The records of a kind whose new versions hold only what changed. A version is written whole, or as a diff of the
 * one it replaces, whichever is worth it, and is read whole either way.
 *
 * A diff cannot be read without the version it was made of. So a chain of them is kept short, and when that version is redacted or moved the
 * log writes what the next one read as, so that it and those after it stay readable.
 *
 * @module
 */
import { type Archetype } from '@cosys/meta';
import type { DraftOf, Kind, RecOf } from '../kernel/kinds.js';
import type { SealedLog } from '../kernel/sealed.js';
import { type Settled } from './answer.js';
import { type Frames } from './frames.js';
import type { Latest } from './records.js';
/** A version that is held and cannot be made whole here, and why. */
export interface Unmade {
    readonly id: string;
    readonly why: string;
}
/** The versions that could not be made whole, such as one whose base has not come or was redacted. */
export interface Without {
    readonly without: readonly Unmade[];
}
/** When a new version is written whole. */
export interface DiffOptions {
    /** The most diffs that a read follows to a whole version. 32 when left out. */
    readonly longest?: number;
}
/**
 * The same kind, whose records may also be diffs. Open the log with it (`kindsOf`) and give it to `diffRecords`. A program that
 * knows the kind without this refuses its diffs, and so `changedKinds` tells it as another schema: begin the next version of the name.
 *
 * The door can hold a diff to its form alone, since the version it was made of may come later. Whoever reads it holds the whole body to the
 * kind's schema.
 */
export declare function withDiffs<In, Out, A extends Archetype | undefined>(kind: Kind<In, Out, A>): Kind<In, Out, A>;
/** The records of a kind, written small and read whole. `diffRecords` makes it. */
export interface DiffRecords<In, Out> {
    /** Saves the first version of an entity, whole. */
    add(d: DraftOf<In>): Promise<string>;
    /** Saves a version in place of the latest and of any written apart from it: what changed, or all of it. */
    replace(d: DraftOf<In>): Promise<string>;
    /** The latest version, whole, as `records` gives it. */
    latest(entity: string): Promise<Latest<Out> & Without>;
    /** Every version of an entity, whole, oldest first. What did not change is one object in all of them, and is frozen. */
    history(entity: string): Promise<Settled<RecOf<Out>[]> & Without>;
    /**
     * A list of numbers at a path of the body, over all versions of an entity, as tensors: each leaf once, and which leaves each
     * version has. No version is put together for it. A leaf has 64 numbers when left out.
     */
    frames(entity: string, path: string, leaf?: number): Promise<Settled<Frames> & Without>;
}
/** The records of a kind that `withDiffs` gave, in a log that was opened with it. */
export declare function diffRecords<In, Out, A extends Archetype | undefined>(log: SealedLog, kind: Kind<In, Out, A>, options?: DiffOptions): DiffRecords<In, Out>;
