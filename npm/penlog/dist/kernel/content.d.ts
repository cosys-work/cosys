/**
 * What is sealed of a record: its entity and its body, as bytes. A body is JSON for whoever
 * writes and reads it. In here its long lists of numbers are bytes, since as text a vector takes several times
 * the room, and most of the time to open it goes on reading digits.
 *
 *     [ [ [path, kind, bytes] ... ], entity, JSON ] and zeros up to a multiple of 64 bytes
 *
 * It is deterministic CBOR. A list that was taken out leaves `null` in the JSON, at its path: a text for the
 * key of an object, and a number for a place in a list. JSON does not end in a zero, so the padding is told
 * from the content.
 *
 * @module
 */
import { type CellKind } from './tile.js';
/** The narrowest kind that holds every number exactly, or `null` for a list that has something else in it. */
export declare function kindOf(xs: readonly unknown[]): CellKind | null;
/** The bytes to seal. The body is one that a tile holds: finite numbers, and keys in order. */
export declare function contentBytes(entity: string, body: unknown): Uint8Array;
/** What was sealed, or a `PenError` when it is not in this form. */
export declare function readContent(bytes: Uint8Array): {
    entity: string;
    body: unknown;
};
