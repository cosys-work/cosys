/**
 * The engine: runs a request for a key over a store.
 *
 * Each request is parsed, then access-checked, then run on one of two sides. A monotone read
 * answers at once and its answer stands. Any other read answers under a signed commitment, or defers
 * and names the commitment it waits for, or, when asked, answers `as-held` and says so. Writes only
 * append, so they never wait; what a unique field or a bound makes of them is settled when read.
 *
 * @module
 */
import { PenLog, type Namespace, type Rec, type SealKind } from '@cosys/meta';
import { type CommitmentKind } from './calm.js';
import { type CommitmentBody } from './commitment.js';
import { type Row } from './evaluate.js';
import { type Schema } from './schema.js';
import { type HasStore } from './store.js';
type Awaitable<T> = T | Promise<T>;
/** What a key may do with an entity's records. */
export type Ability = 'read' | 'write';
/** Who may do what. `tupleAccess` answers from relation tuples. */
export interface Access {
    may(key: string, ability: Ability, entity: string, asOf?: number): Awaitable<boolean>;
}
/**
 * The access check of `@cosys/meta` over a log of grants, `read` and `write` being relations of the entity. The log is one in memory, or a
 * store or an open PenLog, such as the one the records are in. It is read at each call, so a grant or its retraction
 * counts as soon as it is held.
 */
export declare const tupleAccess: (grants: (() => PenLog) | HasStore, namespace: Namespace) => Access;
/** What an engine is given: its schema and store, and what it cannot know by itself. */
export interface EngineOptions<S extends Schema> {
    readonly schema: S;
    /** Where the records are kept: a store, or a PenLog as `PenLog.open` gives it, plain or sealed. */
    readonly store: HasStore;
    readonly access: Access;
    /** A collision-resistant hash of text (SHA-256 in hex, say). It names records. */
    readonly hash: (text: string) => string;
    /** The time a new record is stamped with. */
    readonly now: () => number;
    /** Whether a record that arrived was signed by its author. Checked before it is admitted. */
    readonly authentic: (r: Rec) => Awaitable<boolean>;
}
/** Why a request was refused, for a program to act on. */
export type RefusalCode = 'bad-request' | 'not-allowed' | 'not-held'
/** An entity has more than one current version, and nobody said which to replace. */
 | 'forked'
/** The entity was deleted, and this does not bring it back. */
 | 'deleted' | 'no-seal-rule' | 'outside-close' | 'conflicting-commitments' | 'not-a-signer' | 'already-attested';
/** A request that was refused: its code, and the reason in words. */
export interface Refusal {
    readonly kind: 'refusal';
    readonly code: RefusalCode;
    readonly reason: string;
}
/** The commitment an answer stands on. */
export interface Under {
    readonly kind: CommitmentKind;
    readonly subject: string;
    readonly commitment: string;
}
/** The set of records an as-held answer was read from. */
export interface HeldCut {
    readonly size: number;
    readonly digest: string;
}
/**
 * What a read gives. `settled`: no later record takes the answer back, only extends it; with `under`
 * it is exact and fixed by that commitment. `as-held`: this device's answer over the records in
 * `cut`, which a later record may change. `closed` names records that this device cannot open and that replace, end or ask for
 * the end of one it read, such as a deletion that was redacted since. The answer takes them at their word.
 */
export type ReadOutcome<T = unknown> = {
    readonly kind: 'response';
    readonly standing: 'settled';
    readonly value: T;
    readonly closed?: readonly string[];
    readonly under?: Under;
} | {
    readonly kind: 'response';
    readonly standing: 'as-held';
    readonly value: T;
    readonly closed?: readonly string[];
    readonly cut: HeldCut;
} | {
    readonly kind: 'deferral';
    readonly needs: CommitmentKind;
    readonly why: string;
    readonly awaits: string;
    readonly seal: SealKind;
    /** What a signer could commit now, from the records held; `null` when nothing can be proposed. */
    readonly proposal: CommitmentBody | null;
}
/** The commitment counts, and this device lacks some of the records it names. */
 | {
    readonly kind: 'deferral';
    readonly needs: 'records';
    readonly missing: readonly string[];
} | Refusal;
/** What a write gives: the record that was added, or a refusal. */
export type WriteOutcome<T = Row> = {
    readonly kind: 'effect';
    readonly record: Rec;
    readonly value: T;
    /** The subjects that settle whether this record holds its unique value or counts in its sum. */
    readonly awaits: readonly string[];
} | Refusal;
/** One new version: its id, and the id of the version it replaces. */
export interface Replaced {
    readonly id: string;
    readonly replaces: string;
}
/**
 * What `updateMany` gives: a new version for each current one that matched among the records in `cut`, which is what this
 * device held. A version that has not come yet may match as well, so this never says that everything was changed.
 */
export type ManyOutcome = {
    readonly kind: 'effects';
    readonly standing: 'as-held';
    readonly records: readonly Rec[];
    readonly value: readonly Replaced[];
    readonly cut: HeldCut;
    readonly closed?: readonly string[];
    /** Only when the store failed after it had written some: the versions that matched and were not replaced. */
    readonly unwritten?: readonly string[];
} | Refusal;
/** What `upsert` gives: the record it added, and whether it is the first here or a new version, by the records in `cut`. */
export type UpsertOutcome<T = Row> = (Extract<WriteOutcome<T>, {
    kind: 'effect';
}> & {
    readonly standing: 'as-held';
    readonly did: 'create' | 'update';
    readonly cut: HeldCut;
    readonly closed?: readonly string[];
}) | Refusal;
/** What any request gives. */
export type Outcome = ReadOutcome | WriteOutcome | ManyOutcome | UpsertOutcome;
/** Which records from elsewhere were let in, and why each of the others was not. */
export interface Admitted {
    readonly admitted: readonly string[];
    readonly refused: readonly {
        readonly id: string;
        readonly reason: string;
    }[];
}
/** Answers requests over a store. Each is checked against the schema and the access rule before anything is read or written. */
export declare class Engine<const S extends Schema = Schema> {
    readonly schema: S;
    private readonly o;
    private readonly store;
    /** Concept key (`reading@1`) to its name in the schema. */
    private readonly names;
    private last;
    private queue;
    /** What was loaded last, by its concepts. */
    private readonly kept;
    /** The same for reads of a few entities, while the rest of their concepts is not loaded. */
    private readonly keptFew;
    private readonly digests;
    /** Counts the times that content was taken away. */
    private losses;
    /** Told of this engine's own writes, where the store tells of none. */
    private readonly watchers;
    constructor(options: EngineOptions<S>);
    /** Calls `changed` after each change to the records, and gives a function that stops it. */
    onChange(changed: () => void): () => void;
    /** Runs a request, given as JSON, for `key`. Never throws for what a caller sent. */
    run(key: string, json: unknown): Promise<Outcome>;
    private read;
    /** Names a set of records. The set that was read before is named once. */
    private digestOf;
    private cutOf;
    private asHeld;
    private underClose;
    private chosen;
    private ordered;
    /** Applies entries in order, passing over one that would take the sum below its bound. */
    private replay;
    /** The order a signer could commit next: the longest order anyone attested to, then the rest. */
    private nextOrder;
    private entries;
    /** The live records claiming a unique value, earliest first. */
    private claims;
    private proposeClose;
    private defer;
    private missing;
    /** The commitment that settles a subject, `null` when none counts yet. */
    private settledBy;
    private ballot;
    private inScope;
    private inScopeHeld;
    /** The records a key may read. Access is judged now, never at a time the asker names. */
    private readable;
    /**
     * The records a key may read, and the closed ones, whose refs still count. Nobody here can tell what a closed one was about,
     * so it replaces or ends a record only when its author might write about that record's entity at the time, and a closed
     * request asks for a record on the same terms. Each pair is judged by itself: one that is void takes nothing from the rest.
     */
    private held;
    /** What was loaded, as this key may read it now. Access is asked each time, and what was made before is used again when it says the same. */
    private judge;
    /** The records of a scope, kept from one read to the next for as long as the store says that nothing changed. */
    private load;
    /**
     * What was read for a few entities, with what came for them since. `null` where a closed record may have a say in it: nobody can
     * tell what that is about but by what it names, so the store is asked for everything again.
     */
    private joined;
    /** Whether a key may read all of these, or could not learn more: a closed deletion or request says all it has to in its refs. */
    private isWhole;
    /** What was found by entity, with the closed records that replace or end it: they have no entity to be found by. */
    private withClosed;
    /** The records a read can depend on, those the key may not read left out before anything is computed. */
    private gather;
    /** Records with the ones that replace or end them, and the requests those answer. `after` is given when it is held already. */
    private withLater;
    private alone;
    private stamp;
    /** The id a record's content gives it. */
    idOf(r: Omit<Rec, 'id'>): string;
    /** Why this key cannot write in this store, or `null`. A record is signed by the key that writes it, and by no other. */
    private writerRefusal;
    private append;
    private write;
    /** Adds records of one concept in one call to the store. Where it fails having kept some, `kept` is told which. */
    private writeAll;
    private effect;
    private create;
    private update;
    /** Every one is judged before the first is written, and one that is refused refuses them all. */
    private updateMany;
    private upsert;
    private end;
    private rowsToChange;
    /** Writes a commitment and the caller's attestation to it. */
    commit(key: string, body: CommitmentBody): Promise<WriteOutcome<CommitmentBody>>;
    /** Attests to a commitment another signer wrote. */
    attest(key: string, commitment: string): Promise<WriteOutcome<CommitmentBody>>;
    private cosign;
    /**
     * Why a key may not attest: it is no signer, it lacks a record the commitment names, or it already
     * attested to a conflicting one. The last is a single signer's own promise, read from its own
     * records, so keeping it needs no one else; a key used on two devices has to share them first.
     */
    private attestRefusal;
    private belongs;
    /**
     * Admits records that arrived, each judged on this device by the same rules a local write meets: a
     * content id, a declared concept, a body and refs that fit it, its author's signature and its
     * author's ability to write at its stamp. A record refused because its grant has not arrived is
     * admitted when sent again after it.
     */
    admit(records: readonly Rec[]): Promise<Admitted>;
    private admitRefusal;
}
export {};
