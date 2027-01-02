/**
 * Who belongs to a group, and as of when. A change of membership is a record that says which
 * changes its author knew. An epoch is a set of such changes with all that they knew. So epochs are ordered by
 * containment and not by a number: two managers who change a group apart make two epochs, nobody has to win, and the
 * next change knows both.
 *
 * A record names the epoch its author knew. Whether the author belonged is asked as of that epoch, needs only
 * changes that are there, and is never answered another way later.
 *
 * All of it is in the refs, which a sealed record leaves readable. They name keys and ids, and never a person.
 *
 * | role | on | points at |
 * | --- | --- | --- |
 * | `knows` | a change | an earlier change. A change that knows none begins a group, and its id is the group's |
 * | `adds` | a change | the key of a new member |
 * | `manages` | a change | the key of a new member who may change the group too |
 * | `removes` | a change | the key of someone who is out |
 * | `epoch` | any other record | the changes its author knew |
 *
 * @module
 */
import type { Rec } from '@cosys/meta';
import { type DoorAnswer } from './log.js';
import type { Order } from './order.js';
/** The concept of a record that begins a group or changes who is in it. */
export declare const MEMBERSHIP = "membership@1";
/** The role that points from a change to an earlier one its author knew. */
export declare const KNOWS = "knows";
/** The role that points from a change to the key of a new member. */
export declare const ADDS = "adds";
/** The role that points from a change to the key of a new member who may change the group too. */
export declare const MANAGES = "manages";
/** The role that points from a change to the key of someone who is out. */
export declare const REMOVES = "removes";
/**
 * The role that points from any other record to the changes its author knew. Whether the author belonged is
 * asked as of these.
 */
export declare const EPOCH = "epoch";
type Refs = Rec['refs'];
type Head = Pick<Rec, 'id' | 'concept' | 'author' | 'refs'>;
/** A group as it stood when its members knew some of its changes. */
export interface Epoch {
    readonly group: string;
    /** Everyone in it, managers too. */
    readonly members: ReadonlySet<string>;
    readonly managers: ReadonlySet<string>;
    /** The changes that no other in it knew: enough to name it. */
    readonly heads: readonly string[];
}
/** What one change does to a group, by the keys of those it is about. */
export interface Changes {
    readonly adds?: readonly string[];
    readonly manages?: readonly string[];
    /** Somebody removed and added in one change stays, with only what is added here. */
    readonly removes?: readonly string[];
}
/**
 * The changes of membership that are known here, and the epochs they make. Read those held with `learn` when
 * the log is opened, and ask `mayWrite` in its door.
 */
export declare class Groups {
    private readonly trusts;
    private readonly changes;
    private readonly byId;
    /** Changes that can never count, and why. An id is the hash of its content, so none is judged twice. */
    private readonly refused;
    /** Changes that wait for one they knew, by what they wait for. */
    private readonly waiting;
    private readonly states;
    /**
     * Anyone can begin a group, so `trusts` says which ones may write here. It is asked with the group's id
     * and the key that began it. Once yes, it must stay yes. The records of any other group wait.
     */
    constructor(trusts: (group: string, by: string) => boolean);
    /** Takes in changes in any order. One that waits for another counts once that one is here. */
    learn(records: Iterable<Head>): void;
    /**
     * What a door says of a record's author. A change of membership is judged and learned. Any other has to name
     * its `epoch`, and its author has to belong as of then. `NOT_YET` while a change it names is not here.
     *
     * It does not say that the author still belongs: somebody who was removed can go on naming the old epoch.
     * Whether such a record counts is for a seal (`Seals`), or for the app to show.
     */
    mayWrite(r: Head): DoorAnswer;
    /**
     * What a door says of a record that only a manager may write, as a report that a key was stolen is. It names its `epoch`, and
     * its author has to manage the group as of then.
     */
    mayManage(r: Head): DoorAnswer;
    /** The epoch of these changes and all they knew, or `null` while one of them is not here. */
    epoch(changes: readonly string[]): Epoch | null;
    /** The epoch of every change of a group that is known here, or `null` when it is not. */
    now(group: string): Epoch | null;
    /** How `a` stands to `b`: it `contains` it when it knew every change that `b` did, and more. `null` when one is not known here. */
    orderOf(a: Epoch, b: Epoch): Order | null;
    private trusted;
    /** The changes named and all they knew, or what a door says when that cannot be told. */
    private unionOf;
    private judge;
    /** Judges a change on what it knew alone, so that every device says the same of it. */
    private weigh;
    private epochOf;
    private stateOf;
    /**
     * Whoever was added is in, unless a removal stands that the one who added them did not know. So of an adding
     * and a removal made apart the removal wins, and somebody comes back by an adding that knew it.
     *
     * What a removed manager added without knowing of the removal does not count, and neither does what those they let in
     * added. Their removals do count: apart from a seal nothing tells who was first, and a mistake here
     * keeps somebody out and lets nobody in.
     */
    private workOut;
}
/** The refs of a change to a group as it stood in `from`, or of a new group for `null`. */
export declare const changeOf: (from: Epoch | null, { adds, manages, removes }: Changes) => Refs;
/** The refs by which a record names the epoch its author knows. */
export declare const inEpoch: (epoch: Epoch) => Refs;
export {};
