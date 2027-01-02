/**
 * How the records of one entity come together as one value, by the archetype of their kind. Every device that holds the same
 * records gets the same value, in whatever order they came. The Rust crate does the same, held to `vectors/archetypes.json`.
 *
 * @module
 */
import { type Archetype, type ArchetypeName, type Product, type Versioned } from '@cosys/meta';
/** The type of the value that records with a body `B` come together as, by their archetype. */
export type Merged<B, A> = [A] extends [Versioned] ? B : [A] extends [Product<infer P>] ? {
    readonly [K in keyof P & keyof B]?: Merged<NonNullable<B[K]>, P[K]>;
} : [A] extends [{
    readonly _tag: 'numerical' | 'categorical';
}] ? readonly B[] : [A] extends [{
    readonly _tag: ArchetypeName;
}] ? B : never;
/** Why a body does not fit its archetype, or `null` when it does. With versions nothing is merged, so any body fits. */
export declare const misfit: (a: Archetype, body: unknown) => string | null;
/**
 * The value of these bodies, which come by stamp and then by id, or `null` for none. Each record counts once, so give each once. What each
 * archetype makes of them:
 *
 * - `monoidal`: the sum. An object adds up field by field.
 * - `algebraic`: the greatest of numbers and the union of lists. An object is joined field by field.
 * - `least`: the least of numbers. `any`: true once one is. `every`: true while all are. An object is joined field by field.
 * - `ranked`: the object with the highest number in `rank`, whole. Of two with one rank it is the one whose canonical JSON comes last.
 * - `numerical` and `categorical`: all of them, in order. A measurement is never merged, and a path is its steps.
 * - `ephemeral` and `versioned`: the last.
 * - `product`: each part by its own archetype, and only the parts that some record holds.
 */
export declare const mergedBy: (a: Archetype, bodies: readonly unknown[]) => unknown;
/**
 * Whether what some records come to can stand in their place when later ones are merged in: `mergedBy(a, [value, ...later])` is the value of them
 * all. Not where every record is kept, since there the value is a list of bodies, nor with versions, where a later one names what it replaces.
 */
export declare const carriesOn: (a: Archetype) => boolean;
/** Whether it may also be merged in any order and more than once. The union is left out, since its items stand in the order they came. */
export declare const inAnyOrder: (a: Archetype) => boolean;
