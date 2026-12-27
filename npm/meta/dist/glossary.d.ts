/**
 * The shared glossary: socioware's ubiquitous language as MACER concepts (rings 3 and 4 in
 * `docs/design/seven-rings.md`). Each app's vocabulary is its own olog; a term here is in the
 * ontolog, used the same way by people, records and code across apps.
 *
 * A term names one concept and the record kinds that are records of it, per family. A concept may
 * have one or more kinds (founder, 12 Dec 2026): Care's `grant` and `revoke` are both records of the
 * `grant` concept, one adding a tuple and one retracting it. Families are `record` (the ADR-02 kinds
 * of `@cosys/record`'s registry) and `vt` (vt's MACER concepts); a test in each checks the names.
 *
 * Two words collide across apps, and the founder chose which side is qualified (12 Dec 2026):
 * "role" keeps its everyday sense (a party's job) and ADR-23's incidence role is a "ref role" in
 * prose; "share" keeps Care's sense (a grant) and vt's DKG share is a "key share".
 *
 * The Nepali labels are first candidates for a Nepali reader's review (`neReviewed: false`), except
 * where Care already shows the word.
 *
 * @module
 */
import { Registry, type Concept } from './macer.js';
/** Where a kind's name is registered. */
export type KindFamily = 'record' | 'vt';
export interface Term {
    /** The word in code and in English prose. */
    readonly term: string;
    readonly en: string;
    readonly ne: string;
    /** Whether a Nepali reader has checked `ne` (Care's own strings count as checked). */
    readonly neReviewed: boolean;
    /** One sentence: what the word means across apps. */
    readonly means: string;
    readonly concept: Concept;
    /** The record kinds that are records of this concept, per family. One concept, one or more kinds. */
    readonly kinds: Readonly<Partial<Record<KindFamily, readonly string[]>>>;
}
/** The first six shared terms, in the order the research note gives them. */
export declare const GLOSSARY: readonly Term[];
/** Words that mean two things across apps, and what each sense is called (founder, 12 Dec 2026). */
export declare const COLLISIONS: readonly {
    readonly word: string;
    readonly keeps: string;
    readonly qualified: string;
    readonly as: string;
}[];
/** The glossary's concepts as a registry, so a record of a shared term is admitted like any other. */
export declare const glossaryRegistry: () => Registry;
/** The term a record kind belongs to, or `undefined`: many kinds may name one term. */
export declare function termOfKind(family: KindFamily, kind: string): Term | undefined;
/** The concept key a kind lifts to through the glossary, as `name@version`. */
export declare const conceptOfKind: (family: KindFamily, kind: string) => string | undefined;
