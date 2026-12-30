/**
 * A tile: some records of one concept, laid out by column, in bytes that never change and that
 * are named by their SHA-256.
 *
 * A table is an array along one dimension, its key, so a table's tiles are runs of its rows. A
 * concept's *shape* says which fields of the body get a packed column of their own: whole numbers,
 * numbers, text, booleans, bytes that JSON writes as base64 or hex, and fixed-size blocks of cells for a
 * vector or a piece of a larger array.
 * A shape is a hint about layout. A value that does not fit its column stays in the rest of the body, so
 * decoding always gives back the record that was appended, and two devices may use different shapes.
 *
 * @module
 */
import { type Rec, type Relation } from '@cosys/meta';
/** Kinds of numbers in packed cells, the least byte first as on every device this runs on. */
export declare const CELLS: {
    readonly f32: Float32ArrayConstructor;
    readonly f64: Float64ArrayConstructor;
    readonly i32: Int32ArrayConstructor;
    readonly i16: Int16ArrayConstructor;
    readonly u8: Uint8ArrayConstructor;
};
/** The name of a kind of number in packed cells, such as `f32`. */
export type CellKind = keyof typeof CELLS;
/** Packed numbers as a typed array. */
export type Cells = InstanceType<(typeof CELLS)[CellKind]>;
/**
 * What a packed column holds: whole numbers, numbers, texts, booleans, bytes, or a block of `size` cells for
 * each record. It is about layout alone, so a value that does not fit stays in the body.
 */
export type ColumnType = 'int' | 'real' | 'text' | 'bool'
/** Bytes, which the body has as text in one of these two forms. */
 | 'base64' | 'hex' | {
    readonly cells: CellKind;
    readonly size: number;
};
/** Columns by path into the body, with `.` between keys: `{ 'pulse.rate': 'int' }`. */
export type Shape = Readonly<Record<string, ColumnType>>;
/** A shape for each concept that has one, by `name@version`. */
export type Shapes = Readonly<Record<string, Shape>>;
/**
 * Records that cannot be laid out as a tile, bytes that are not one, or a tile that the log names and does
 * not hold.
 */
export declare class TileError extends Error {
    readonly name = "TileError";
}
/** The value at a path of a body, or `undefined`. */
export declare function valueAt(body: unknown, path: string): unknown;
/** The bytes, or `null` when the text is not the one way to write them. */
export declare function bytesOfBase64(text: unknown): Uint8Array | null;
/** A tile's bytes with their name. */
export interface EncodedTile {
    readonly id: string;
    readonly bytes: Uint8Array;
}
/** The name of a tile: the SHA-256 of its bytes, in hex. */
export declare const tileId: (bytes: Uint8Array) => string;
/** A record's body nests at most this many lists and objects in one another. */
export declare const MOST_DEEP = 100;
/** Whether all text in a value, its keys too, is in whole characters. The value is one `unfit` passed. */
export declare const hasWholeText: (x: unknown) => boolean;
/**
 * Why a record cannot be kept, or `null`. A tile can come from anyone, and what is refused here would
 * otherwise throw where nothing expects it: half a character in a key, or a body too deep to walk.
 */
export declare function unfit(r: Rec): string | null;
/** One record's text: keys in order, so equal records are equal text on every engine and device. */
export declare const textOf: (r: Rec) => string;
/** The kernel's own copy of a record, with its keys in order. */
export declare const normal: (r: Rec) => Rec;
/**
 * A body's own copy with its keys in order, as `normal` makes it but without the text in between. `undefined` for one that
 * holds more than plain JSON does, such as a date or a hole in a list: only `normal` says what becomes of that.
 */
export declare function plainCopy(x: unknown, left?: number): unknown;
/** Packs records of one concept, in canonical order: the same set and shape give the same bytes. */
export declare const encodeTile: (records: readonly Rec[], shape?: Shape) => EncodedTile;
/** `encodeTile` for copies that `normal` made for this call alone: it takes them apart. */
export declare function packTile(copies: Rec[], shape: Shape): EncodedTile;
/**
 * About how many bytes a record takes in a tile, given the length of its text. Hashes and sealed content take
 * less there than as text.
 */
export declare function sizeIn(text: number, r: Rec): number;
interface Column {
    readonly path: string;
    /** For each row, its place among the column's values, or -1. */
    readonly places: Int32Array;
    /** A value as the body has it. */
    readonly value: (place: number) => unknown;
    /** Fixed-size blocks of numbers, one after another. */
    readonly blocks?: {
        readonly size: number;
        readonly data: Cells;
    };
    /** A value's bytes, in a column of bytes. */
    readonly bytes?: (place: number) => Uint8Array;
}
/** A decoded tile. Its columns are read in place, and a whole record is built only when asked for. */
export declare class Tile {
    readonly id: string;
    readonly concept: string;
    readonly stamps: Float64Array;
    readonly ids: readonly string[];
    readonly authors: readonly string[];
    readonly entities: readonly string[];
    private readonly links;
    private readonly columns;
    private readonly rest;
    private bodies;
    constructor(id: string, concept: string, stamps: Float64Array, ids: readonly string[], authors: readonly string[], entities: readonly string[], links: Links, columns: ReadonlyMap<string, Column>, rest: string);
    get count(): number;
    private restOf;
    /**
     * The value at a path of one record's body, or `undefined`. The record's own fields are `@id`,
     * `@author`, `@stamp` and `@entity`.
     */
    value(path: string, at: number): unknown;
    /** The packed blocks at a path, one after another, and each row's place among them or -1. */
    blockOf(path: string): {
        places: Int32Array;
        size: number;
        data: Cells;
    } | null;
    /** The cells at a path, read in place where they have a column; `null` if they are not numbers. */
    cells(path: string, at: number): ArrayLike<number> | null;
    /** The bytes at a path, read in place, or `null` when the row has no bytes in a column there. */
    bytes(path: string, at: number): Uint8Array | null;
    body(at: number): unknown;
    refs(at: number): Relation[];
    /** One record; `bodiless` leaves its body out, as `null`. */
    record(at: number, bodiless?: boolean): Rec;
}
/** The refs of all records in one run: where each record's end, and a role and a target for each ref. */
interface Links {
    readonly ends: Uint32Array;
    readonly roles: readonly string[];
    readonly targets: readonly string[];
}
/** Reads a tile. Anything that is not one, or was altered since it was named, is a `TileError`. */
export declare function decodeTile(bytes: Uint8Array, expected?: string): Tile;
export {};
