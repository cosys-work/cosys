/**
 * Time-based MACER (ADR-37 §15): one data model across time and states.
 *
 * A concept with an edit window keeps every version of an entity. A later version may strike out an
 * earlier one (relation `strikes`); nothing is erased. While the window is open, the live version is
 * the latest unstruck one. The window closes by a witnessed seal whose record names the versions it
 * saw (its cut, relation `seals`); from then on only those versions count, so a version written
 * after the close changes nothing, however it is stamped. "Open", "final" and "struck" are views,
 * never stored flags.
 *
 * A concept with private drafts keeps its versions on the author's devices: only the final version
 * is published, as a fresh record that names no draft (call T5).
 *
 * @module
 */
import { type Concept, type Rec } from './macer.js';
import { type PenLog } from './log.js';
import { type Attestation } from './seal.js';
/** Why a version's strike-outs are malformed, or `null`. */
export declare function strikeRefusal(v: Rec, byId: (id: string) => Rec | undefined): string | null;
/** The versions of one entity under one concept, well-formed ones only, in canonical order. */
export declare function versions<B>(log: PenLog<B>, concept: string, entity: string): Rec<B>[];
/** A window's close: the seal's attestations, and the ids of the versions it saw (its cut). */
export interface Close {
    readonly attestations: readonly Attestation[];
    readonly cut: readonly string[];
}
/**
 * When the window of a concept is closed by this close, the witnessed time (call T4); otherwise
 * `null`. A concept with no window never closes.
 */
export declare function closedAt(concept: Concept, close: Close | undefined): number | null;
/**
 * The live version: the latest version not struck by another counted version, ties to the higher id.
 * Before a close counts, every held well-formed version counts; after it, only the versions in its cut.
 */
export declare function live<B>(log: PenLog<B>, concept: Concept, conceptKeyOf: string, entity: string, close?: Close): Rec<B> | null;
/** Whether a new version may still be written: the window is open (no counted close). */
export declare const windowOpen: (concept: Concept, close?: Close) => boolean;
/**
 * The final version, published for a concept with private drafts: a fresh record with the live
 * version's content, its `strikes` relation dropped so it names no draft, and a new id from `idOf`.
 * Returns `null` while the window is open or nothing stands.
 */
export declare function publishFinal<B>(log: PenLog<B>, concept: Concept, conceptKeyOf: string, entity: string, close: Close, idOf: (r: Omit<Rec<B>, 'id'>) => string): Rec<B> | null;
/**
 * The private-drafts fence, read on a shared log (call T5): why it leaks a draft, or `null`. A
 * shared log holds at most one version per author and entity of a private concept, and none that
 * strikes another.
 */
export declare function draftLeak(shared: PenLog, conceptKeyOf: string): string | null;
