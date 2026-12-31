import { type RotationChain, type RotationRow } from './rotation.js';
/** The fewest days a recovery waits: long enough for a phone that still holds the key to answer. */
export declare const MIN_WAIT_DAYS = 2;
/** The wait her guardian list names unless she chooses another. */
export declare const DEFAULT_WAIT_DAYS = 7;
/** The most guardians a list names. */
export declare const MAX_GUARDIANS = 9;
export interface GuardianListFields {
    readonly id: string;
    /** Her key, which signs the list. */
    readonly account: string;
    /** Her guardians' keys, each a person she paired with, sorted. */
    readonly guardians: readonly string[];
    /** How many of them must vouch for a recovery. */
    readonly threshold: number;
    /** How many days a recovery waits before it counts. */
    readonly waitDays: number;
    readonly at: string;
}
export interface GuardianList extends GuardianListFields {
    readonly kind: 'guardians';
    readonly signature: string;
}
/** Her guardian list, signed with her key's seed. Throws on a list that would not verify. */
export declare function signGuardianList(seed: Uint8Array, fields: Omit<GuardianListFields, 'account'>): GuardianList;
/** Whether a value is a guardian list her key signed. Never throws. */
export declare function verifyGuardianList(value: unknown): value is GuardianList;
export interface RecoveryFields {
    readonly id: string;
    /** The key she lost. */
    readonly from: string;
    /** The key she made on her new phone. */
    readonly to: string;
    readonly at: string;
}
export interface Vouch {
    /** The guardian's key. */
    readonly guardian: string;
    /** The guardian's signature over the recovery's words. */
    readonly signature: string;
}
export interface Recovery extends RecoveryFields {
    readonly kind: 'recovery';
    /** The new key's signature: she holds it. */
    readonly toSignature: string;
    readonly vouches: readonly Vouch[];
}
/** A recovery her new key signs, naming the key she lost; no guardian has vouched yet. */
export declare function signRecovery(newSeed: Uint8Array, fields: {
    readonly id: string;
    readonly from: string;
    readonly at: string;
}): Recovery;
/** Whether a recovery is well formed and her new key signed it; vouches are not counted here. */
export declare function verifyRecoveryClaim(value: unknown): value is Recovery;
/** A guardian's vouch for a recovery, signed with the guardian's own key's seed. */
export declare function signVouch(guardianSeed: Uint8Array, recovery: Recovery): Vouch;
/** Whether a vouch is a signature over this recovery by the key it names. Never throws. */
export declare function verifyVouch(recovery: RecoveryFields, vouch: unknown): vouch is Vouch;
/** The recovery with a vouch added, once per guardian. */
export declare function withVouch(recovery: Recovery, vouch: Vouch): Recovery;
export interface Refusal {
    readonly kind: 'recovery-refusal';
    /** The recovery refused. */
    readonly recovery: string;
    /** The key the recovery named as lost, which signs the refusal. */
    readonly from: string;
    readonly at: string;
    readonly signature: string;
}
/** A refusal of a recovery, signed by the key it named as lost. */
export declare function signRefusal(seed: Uint8Array, recovery: RecoveryFields, at: string): Refusal;
/** Whether a value is a refusal its key signed. Never throws. */
export declare function verifyRefusal(value: unknown): value is Refusal;
export type RecoveryStanding = {
    readonly kind: 'stands';
}
/** Enough guardians vouched; it counts from `until` unless refused first. */
 | {
    readonly kind: 'waiting';
    readonly until: string;
}
/** Fewer guardians on her list vouched than it asks for. */
 | {
    readonly kind: 'short';
    readonly vouched: number;
    readonly threshold: number;
}
/** The lost key refused it. */
 | {
    readonly kind: 'refused';
}
/** No guardian list the lost key signed before the recovery: nobody can vouch. */
 | {
    readonly kind: 'no-guardians';
} | {
    readonly kind: 'invalid';
};
/**
 * The guardian list in force for a key at a time: the latest list that key signed no later than
 * then. A list signed after the recovery cannot change who vouches for it.
 */
export declare function listInForce(lists: readonly unknown[], account: string, at: string): GuardianList | null;
/** Whether a recovery counts now, under the lists and refusals a phone holds. */
export declare function recoveryStanding(recovery: unknown, lists: readonly unknown[], refusals: readonly unknown[], now: number): RecoveryStanding;
/**
 * Her chain from the key a receiver paired with, folding her rotations and the recoveries that
 * stand, as `foldRotations` (`./rotation.ts`) folds rotations alone: the same in any order; a key
 * that names two successors, by rotation or recovery, ends the chain there; a step back to a key
 * already on the chain is passed over. The result is a `RotationChain`, so `signedInChain` checks a
 * row against it unchanged.
 */
export declare function foldChain(rotations: readonly RotationRow[], recoveries: readonly unknown[], lists: readonly unknown[], refusals: readonly unknown[], paired: string, now: number): RotationChain;
