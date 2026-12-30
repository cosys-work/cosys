/**
 * Models are boxes (ADR-41 §1): Mealy machines whose state is a fold of their log
 * (`Box R := Mealy R (List R)`, `spec/Macer/Box.lean`), and views are folds over the log.
 *
 * `run` folds a log in its canonical order, so a model is log-determined by construction: two
 * computers holding the same records reach the same state. The law kit checks the stronger claim a
 * monotone model makes, that any arrival order reaches it too (`spec/Macer/AsOf.lean`, `recv_fold`).
 *
 * @module
 */
import type { Rec } from './macer.js';
import { PenLog, type OpenLog } from './log.js';
/** A box: an initial state, a step per record, and what it emits on that step. */
export interface Model<S, B = unknown> {
    readonly name: string;
    readonly init: S;
    readonly step: (state: S, r: Rec<B>) => S;
    /** What the box emits on reading `r` in `state` (the Mealy output). Defaults to nothing. */
    readonly emit?: (state: S, r: Rec<B>) => readonly Rec[];
}
/** The state after reading every record of the log, in canonical order. */
export declare function run<S, B>(m: Model<S, B>, log: PenLog<B>): S;
export declare function run<S, B>(m: Model<S, B>, log: OpenLog): Promise<S>;
/** The state after reading `records` in the order given. */
export declare function fold<S, B>(m: Model<S, B>, records: readonly Rec<B>[]): S;
/** The records a model emits reading a log, in order. */
export declare function outputs<S, B>(m: Model<S, B>, log: PenLog<B>): Rec[];
/** A view: a named fold of a log into an answer (ADR-41 §1). */
export interface View<T, B = unknown> {
    readonly name: string;
    readonly of: (records: readonly Rec<B>[]) => T;
    /** Answer equality, for the laws. Defaults to structural JSON equality. */
    readonly equals?: (a: T, b: T) => boolean;
}
/** A view read from a model's final state. */
export declare const viewOf: <S, T, B>(m: Model<S, B>, project: (s: S) => T, name?: string) => View<T, B>;
/** Read a view of a log. */
export declare function read<T, B>(v: View<T, B>, log: PenLog<B>): T;
export declare function read<T, B>(v: View<T, B>, log: OpenLog): Promise<T>;
/** Read a view as of record time `t` (ADR-37 §14): the cut, then the view. */
export declare function readAsOf<T, B>(v: View<T, B>, log: PenLog<B>, t: number): T;
export declare function readAsOf<T, B>(v: View<T, B>, log: OpenLog, t: number): Promise<T>;
/** Structural equality used when a view or merge gives none. */
export declare const jsonEquals: (a: unknown, b: unknown) => boolean;
