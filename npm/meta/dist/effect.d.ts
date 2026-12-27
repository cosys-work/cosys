/**
 * Effects are algebraic (ADR-41 §3): an operation is named with its equations. The kernel effect
 * signature holds every verb the platform supports (ADR-41 §4, call M4); a model is a handler of it.
 *
 * CALM, read as a fact about effect theories: an operation whose equations make it commutative and
 * idempotent runs on any device in any order; one that asks for an absence waits for the seal the
 * signature names.
 *
 * @module
 */
import type { Rec } from './macer.js';
/** The kinds of seal an operation can wait for. */
export type SealKind = 'quorum' | 'witness' | 'lease';
/** One operation of an effect signature, with the equations it claims (ADR-41 §4). */
export interface Operation {
    readonly name: string;
    /** Two uses in either order give the same view. */
    readonly commutative: boolean;
    /** A use applied twice is applied once. */
    readonly idempotent: boolean;
    /** The seal it waits for, when its meaning asks for an absence; `null` when none. */
    readonly seal: SealKind | null;
    /** Reserved: a person signs it; an agent key alone may not (ADR-36, ADR-41 §4). */
    readonly reserved: boolean;
    /** The equations in words, for readers and docs. */
    readonly equations: string;
}
/** ADR-41 §4's table, in order. */
export declare const KERNEL: readonly Operation[];
/** An effect signature: a set of operations, each named once. */
export declare class Signature {
    readonly operations: readonly Operation[];
    private readonly byName;
    constructor(operations: readonly Operation[]);
    /** The operation of that name, if the signature has one. */
    get(name: string): Operation | undefined;
    /** A signature with more operations: a product's verb is reviewed like a new archetype (ADR-41 §4). */
    extend(more: readonly Operation[]): Signature;
}
/** The kernel's effect signature: every kernel verb with its equations (ADR-41 §4). */
export declare const kernel: Signature;
/** CALM: runs on any device, in any order, with no coordination. */
export declare const coordinationFree: (o: Operation) => boolean;
/** Who signs: a person, or an agent acting under a grant. */
export type Signer = {
    readonly kind: 'person';
    readonly key: string;
} | {
    readonly kind: 'agent';
    readonly key: string;
};
/** Agents draft, people sign: why this signer may not perform the operation, or `null`. */
export declare function signRefusal(o: Operation, signer: Signer): string | null;
/** One use of an operation: what a door hands a handler. */
export interface Call<P = unknown> {
    readonly op: string;
    readonly payload: P;
    readonly signer: Signer;
    readonly stamp: number;
}
/**
 * A handler gives operations meaning: from its state and a call, the records it emits. Its state
 * is a fold of its log (see `model.ts`), so a handler is a model.
 */
export type Handler<S, P = unknown> = (state: S, call: Call<P>) => readonly Rec[];
/**
 * A deferral: a step that waits, naming the operation, the kind of seal it waits for and what that
 * seal is about (a record id, a rule's name, a deadline's id). A seal of that kind on that subject
 * releases it; nothing else does, so an absence never decides it.
 */
export interface Deferral {
    readonly op: string;
    readonly seal: SealKind;
    readonly awaits: string;
}
/** What one step of a during machine gives. */
export type StepOutcome<R = unknown> = {
    readonly kind: 'response';
    readonly value: R;
} | {
    readonly kind: 'effect';
    readonly records: readonly Rec[];
} | {
    readonly kind: 'deferral';
    readonly deferral: Deferral;
};
/**
 * The outcome of a call to an operation: a deferral when the operation waits for a seal (read from
 * the signature, never from the call), otherwise the records its handler emits.
 */
export declare function stepOutcome(o: Operation, awaits: string, emit: () => readonly Rec[]): StepOutcome;
/** A seal that has arrived: its kind and the subject it is about. */
export interface SealArrival {
    readonly seal: SealKind;
    readonly subject: string;
}
/** Whether these seals release the deferral: one of its kind, about its subject. */
export declare const releases: (d: Deferral, arrived: readonly SealArrival[]) => boolean;
