/**
 * Keys that were stolen, and what becomes of what they signed. A report is a record by somebody else: a
 * manager of the group, or a recovery key that is kept away from every device. It names the stolen key, and the
 * records by it that count because whoever reports it held them already.
 *
 * From then on a record by that key waits at the door, until a report says that it counts or refuses it. One that a
 * device held before the report came stays as it is: nothing that could be read is closed by a report alone.
 *
 * Nothing here is taken back. A key that was reported stays so, and its owner goes on with another. Of a record that one
 * report counts and another refuses, it counts.
 *
 * All of it is in the refs, which a sealed record leaves readable. They name keys and ids, and never a person.
 *
 * | role | on | points at |
 * | --- | --- | --- |
 * | `stolen` | a report | the key that was stolen |
 * | `counts` | a report | a record by that key that counts |
 * | `refuses` | a report | a record by that key that does not |
 *
 * @module
 */
import type { Rec } from '@cosys/meta';
import { type DoorAnswer } from './log.js';
/** The concept of a report: a key was stolen, and these of its records count. */
export declare const STOLEN_KEY = "stolen-key@1";
/** The role that points from a report to the key that was stolen. */
export declare const STOLEN = "stolen";
type Refs = Rec['refs'];
type Head = Pick<Rec, 'id' | 'concept' | 'author' | 'refs'>;
/**
 * The reports that are known here. Give one to `PenLog.open` as `stolen`: the log reads the reports that it holds, asks this
 * before its own door, and closes what is refused.
 */
export declare class StolenKeys {
    private readonly mayReport;
    /** The keys that were reported. */
    private readonly keys;
    /** By the record, whoever said that it counts and whoever refused it. */
    private readonly counting;
    private readonly refusing;
    /**
     * `mayReport` says whether the author of a report may make it, as a door does: `groups.mayManage(r)`, say, or that it is the
     * recovery key. Every device must answer alike, and once it says yes it must stay yes.
     */
    constructor(mayReport: (report: Head) => DoorAnswer);
    /** Takes in reports that are held, which passed the door when they came. */
    learn(records: Iterable<Head>): void;
    /** Whether this key was reported. */
    has(key: string): boolean;
    /** What a door says of a record, where `rest` is what it says when no key is stolen. */
    mayWrite<R extends Head>(r: R, rest: (r: R) => DoorAnswer): DoorAnswer;
    /** `counts` too for a record by a key that nobody reported. `null` while it waits to be counted or refused. */
    settled(r: Pick<Head, 'id' | 'concept' | 'author'>): 'counts' | 'refused' | null;
    /** Every record that a report names. */
    named(): string[];
    private saidBy;
}
/**
 * The refs of the reports that say a key was stolen, and which of its records count or do not. There is more than one only
 * when they name very many records: save them all together. Give the epoch its author knows beside them (`inEpoch`).
 */
export declare function reportOf(key: string, { counts, refuses }?: {
    counts?: readonly string[];
    refuses?: readonly string[];
}): Refs[];
export {};
