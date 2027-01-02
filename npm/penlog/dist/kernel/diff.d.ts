/**
 * What changed from one body to the next. A body is a tree that is never written over, as a persistent
 * data structure in a functional language: the next version is the old tree with a few branches put in, and all the rest is shared. A
 * diff is those branches.
 *
 *     { "@diff": {
 *         "put":    [ [path, value] ... ],                 a value set or added
 *         "cut":    [ path ... ],                          a key taken out
 *         "splice": [ [path, start, count, insert] ... ],  part of a text or a list replaced
 *         "cells":  [ [path, leaf, at, v] ... ]            leaves of a list of numbers replaced
 *     } }
 *
 * A path is the keys and places that lead to a value in the **old** body. No path leads to or through another, so the order
 * does not matter and each is applied by itself. In `cells` the list is cut into leaves of `leaf` numbers, `at` names those that
 * changed in rising order, and `v` has their new numbers one after another. So it is a sparse tensor: `v` is copied
 * to `at * leaf` and no digit is read. The body is plain JSON, and when it is sealed `at` and `v` become packed bytes as any long
 * list does, so the stored form has nothing new.
 *
 * @module
 */
import { type Rec } from '@cosys/meta';
/** Keys and places that lead to a value in a body. */
export type Path = readonly (string | number)[];
/** The parts of a diff. One that is empty is left out. */
export interface DiffParts {
    readonly put?: readonly (readonly [Path, unknown])[];
    readonly cut?: readonly Path[];
    readonly splice?: readonly (readonly [
        path: Path,
        start: number,
        count: number,
        insert: string | readonly unknown[]
    ])[];
    readonly cells?: readonly (readonly [
        path: Path,
        leaf: number,
        at: readonly number[],
        v: readonly number[]
    ])[];
}
/** The body of a record that holds only what changed. */
export interface Diff {
    readonly '@diff': DiffParts;
}
/** Whether a body holds only what changed. An app's own body never has this key alone. */
export declare const isDiff: (body: unknown) => body is Diff;
export declare function alike(a: unknown, b: unknown): boolean;
/** A body as a tile gives it back, with its keys in order. */
export declare const normalBody: (body: unknown) => unknown;
/**
 * What changed from `old` to `next`, or `null` when that takes as much room as `next` itself. Both are bodies, as an app
 * writes them. No change at all is a diff with no parts.
 */
export declare function diffOf(old: unknown, next: unknown): Diff | null;
/** The parts of a diff that anyone can have written, or a `PenError`. Nothing is said of the body it belongs to. */
export declare function changesIn(body: unknown): Required<DiffParts>;
/** Whether these leaves lie in a list of this length, with a number for each place in them. */
export declare function inListOf(length: number, leaf: number, at: readonly number[], v: readonly number[]): boolean;
/**
 * The next body, from the one that the diff was made of. `old` is left as it was, and the two share all that did not
 * change. A diff that is not one, or is of another body, is a `PenError` where that can be told.
 */
export declare function withDiff(old: unknown, diff: unknown): Rec['body'];
