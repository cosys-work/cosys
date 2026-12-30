/**
 * Which records count, by a signed list. A seal is a record that names the records that count and
 * those that do not. A later seal extends earlier ones and lists only what is new, so what a seal says is its own
 * list with all that it extends, and seals are ordered by containment.
 *
 * A seal counts once enough of its signers agreed to it, by a rule known ahead of it. More than half of them have
 * to, and a signer agrees only to what contains all they agreed to before. Then any two seals that count are both
 * inside one that a signer of both agreed to, so they never say opposite things of a record. When they do, a signer broke that
 * promise, and `signedApart` names them.
 *
 * What a seal says of a record is never taken back, by it or by one that extends it. What it does not name is not
 * settled yet, and no answer here comes from something not being held.
 *
 * These rules are provisional, and each has a test. A library or an app adds its own as a `SealRule`.
 *
 * All of it is in the refs, which a sealed record leaves readable. They name ids, and never a person.
 *
 * | role | on | points at |
 * | --- | --- | --- |
 * | `of` | a seal, a stamp | what is sealed: a group's id, or any name agreed ahead |
 * | `extends` | a seal | an earlier seal of the same |
 * | `counts` | a seal | a record that counts |
 * | `refuses` | a seal | a record that does not count |
 * | `agrees` | a stamp | a seal that its author agrees to, and so to all that it extends |
 * | `saw` | a stamp | a record that its author had seen by the stamp's time |
 *
 * @module
 */
import { type Rec } from '@cosys/meta';
import { type DoorAnswer } from './log.js';
/** The concept of a seal: a record that lists which records count and which do not. */
export declare const SEAL = "seal@1";
/** The concept of a stamp, by which a key agrees to seals and says what it had seen. */
export declare const STAMP = "stamp@1";
/** The role that points from a seal or a stamp to what is sealed: a group's id, or any name agreed ahead. */
export declare const OF = "of";
/** The role that points from a seal to an earlier one of the same, whose lists it takes over. */
export declare const EXTENDS = "extends";
/** The role that points from a seal to a record that counts. */
export declare const COUNTS = "counts";
/** The role that points from a seal to a record that does not count. */
export declare const REFUSES = "refuses";
/** The role that points from a stamp to a seal its author agrees to, and so to all that the seal extends. */
export declare const AGREES = "agrees";
/** The role that points from a stamp to a record its author had seen by the stamp's time. */
export declare const SAW = "saw";
type Refs = Rec['refs'];
type Head = Pick<Rec, 'id' | 'concept' | 'author' | 'stamp' | 'refs'>;
/** So many of these keys, each once, and never more than there are. */
declare abstract class Enough {
    readonly need: number;
    readonly among: ReadonlySet<string>;
    protected constructor(among: Iterable<string>, need: number);
}
/** Whose agreement makes a seal count: `need` of the keys in `among`, and more than half of them. */
export declare class Quorum extends Enough {
    protected readonly who = "signers";
    /** Throws when half of the keys could agree without the other half, since two seals could then count that share no signer. */
    static of(among: Iterable<string>, need: number): Quorum;
}
/** Who has to have seen a record before leaving it out is held against a seal: `need` of the keys in `among`. */
export declare class Witnesses extends Enough {
    protected readonly who = "witnesses";
    static of(among: Iterable<string>, need: number): Witnesses;
}
/** What seals say together. */
export interface SealedList {
    readonly of: string;
    readonly counts: ReadonlySet<string>;
    readonly refuses: ReadonlySet<string>;
    /** The seals that no other of them extends: enough to name this, and what the next one extends. */
    readonly heads: readonly string[];
}
/** A seal as an added rule sees it. */
export interface NewSeal extends Head {
    readonly of: string;
    readonly counts: readonly string[];
    readonly refuses: readonly string[];
    /** What the seals it extends say together. */
    readonly before: SealedList;
}
/**
 * A rule that a library or an app adds. It is asked of each seal that the rules here let in, and can only refuse one more.
 *
 * It answers from the seal it is given and nothing else: no clock, no setting, no other record. Then every
 * device says the same in any order of arrival. Every device of a log needs the same rules. Refused seals are not
 * kept, so give a new rule to a new name (`of`) and let older names be.
 */
export interface SealRule {
    /** Stands before the reason, so that whoever is refused knows whose rule it was. */
    readonly name: string;
    /** Why the seal may never come in, or `null`. */
    judge(seal: NewSeal): string | null;
}
/** `contested` when seals that count say both, which takes a signer who agreed to both. */
export type Said = 'counts' | 'refused' | 'contested';
/** A record that a seal says nothing of, though witnesses had seen it by the seal's own time. */
export interface LeftOut {
    readonly record: string;
    /** The stamps that show it. */
    readonly stamps: readonly string[];
}
/**
 * The seals that are known here, and what they settle. Read those held with `learn` when the log is opened,
 * and ask `mayWrite` in its door, beside the question who may write.
 */
export declare class Seals {
    private readonly rule;
    private readonly added;
    private readonly seals;
    private readonly byId;
    /** Which seals name a record, on each side. */
    private readonly counting;
    private readonly refusing;
    /** By what is sealed and the seal, who agreed. */
    private readonly agreed;
    /** By what is sealed and the record that was seen, the stamps by their ids. */
    private readonly seen;
    /** Seals that can never count, and why. An id is the hash of its content, so none is judged twice. */
    private readonly refused;
    /** Seals that wait for one they extend, by what they wait for. */
    private readonly waiting;
    /** The seals of each name that count, until something new is learned. */
    private readonly standing;
    /**
     * Anyone can write a seal, so `rule` says whose agreement makes one count, for what is sealed. Once it is given it must stay: to change who signs, begin another name. `null` while nobody was agreed on.
     *
     * `added` are the rules of the app and of its libraries, asked in this order.
     */
    constructor(rule: (of: string) => Quorum | null, added?: readonly SealRule[]);
    /** Takes in seals and stamps in any order. A seal that waits for another counts once that one is here. */
    learn(records: Iterable<Head>): void;
    /**
     * What a door says of a seal or a stamp, which it also learns. It lets any other record in. `NOT_YET` while a
     * seal it extends is not here. That it is let in does not say that it counts.
     */
    mayWrite(r: Head): DoorAnswer;
    /**
     * What the seals that count say of a record, or `null` while none of them names it. As more arrives, `null` can become an
     * answer, and an answer can only become `contested`.
     */
    now(of: string, record: string): Said | null;
    /** What one seal says of a record, with all it extends. It never changes. `null` too when the seal is not known here. */
    asOf(seal: string, record: string): Said | null;
    /** What these seals say together, or without them every seal that counts now. `null` when one is not known here. */
    sealed(of: string, seals?: readonly string[]): SealedList | null;
    private listOf;
    /** Whether a seal counts. Once it does, it always does. */
    isCounting(seal: string): boolean;
    /**
     * Why this key may not agree to a seal, or `null`. Ask it before stamping a seal: it names an earlier one that the key
     * agreed to and that this one does not extend. Seal the two together instead.
     */
    mayAgree(key: string, seal: string): string | null;
    /** The signers who agreed to two seals that stand apart, with one such pair each. No later record takes it back. */
    signedApart(of: string): {
        readonly by: string;
        readonly seals: readonly [string, string];
    }[];
    /**
     * The records that a seal leaves out without saying so, though `witnesses.need` of the witnesses had stamped
     * them before the time the seal itself gives. It needs only records that are there, so no later one takes it back. To leave a record out openly, a seal `refuses` it.
     *
     * Neither the seal's author nor its signers are witnesses here. A seal that gives an early time leaves
     * out less by this measure, and what came after that time is then plainly not settled.
     */
    leftOut(seal: string, witnesses: Witnesses): readonly LeftOut[];
    private said;
    /** The seals a key wrote or stamped. */
    private signedBy;
    /** Whoever agrees to a seal agrees to all that it extends, so what counts is closed under `extends`. */
    private countingOf;
    private judge;
    /** Judges a seal on what it extends alone, so that every device says the same of it. */
    private weigh;
}
/** The refs of a seal of `of`, on top of what `from` says. List only what is new. */
export declare const sealOf: (of: string, from: SealedList | null, { counts, refuses }: {
    counts?: readonly string[];
    refuses?: readonly string[];
}) => Refs;
/** The refs of a stamp: its author has seen these records, and agrees to these seals. */
export declare const stampOf: (of: string, { saw, agrees }: {
    saw?: readonly string[];
    agrees?: readonly string[];
}) => Refs;
export {};
