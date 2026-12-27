/**
 * The codec the generated types sit on: a value to a CBOR item of ADR-37 §9a's profile and back,
 * over `@cosys/cbor` (the inlined CBOR.js).
 *
 * `encode` writes CBOR.js's deterministic encoding of the item. `decode` asks CBOR.js for a strict
 * decode, which refuses any encoding that is not deterministic, reads the value, and keeps it only
 * if encoding it again gives the input, as the spec's `decode` does (`spec/Macer/Codec.lean`): an
 * unknown key, a float, a tag or a `null` is refused, because no value of ours encodes to it.
 *
 * @module
 */
import { type CborMap, type CborObject } from '@cosys/cbor';
/** Why bytes or JSON were refused. */
export declare class MacerError extends Error {
    name: string;
}
/** A type of the profile: its item both ways, its validity, and its JSON both ways. */
export interface Codec<T> {
    toItem(value: T): CborObject;
    fromItem(item: CborObject): T;
    valid(value: T): boolean;
    toJson(value: T): unknown;
    fromJson(json: unknown): T;
}
/** A value's bytes. */
export declare function encode<T>(codec: Codec<T>, value: T): Uint8Array;
/** A value from its bytes, if they are exactly the bytes `encode` writes for it. */
export declare function decode<T>(codec: Codec<T>, bytes: Uint8Array): T;
/** A product: its present fields, keyed by number. */
export declare function product(fields: readonly (readonly [number, CborObject | undefined])[]): CborMap;
/** A sum: `[index, { arguments }]`. */
export declare function sum(index: number, args: readonly (readonly [number, CborObject | undefined])[]): CborObject;
/** The map of a product. */
export declare function asProduct(item: CborObject): CborMap;
/** The index and the arguments of a sum. */
export declare function asSum(item: CborObject): readonly [number, CborMap];
/** A required field. */
export declare function field<T>(map: CborMap, key: number, codec: Codec<T>): T;
/** An optional field, spread into the object: absent is no key at all. */
export declare function optField<K extends string, T>(map: CborMap, key: number, name: K, codec: Codec<T>): {
    [P in K]?: T;
};
/** The object a JSON value must be. */
export declare function asObject(json: unknown): Readonly<Record<string, unknown>>;
export declare const bool: Codec<boolean>;
export declare const uint8: Codec<number>;
export declare const uint16: Codec<number>;
export declare const uint32: Codec<number>;
export declare const uint64: Codec<bigint>;
export declare const int64: Codec<bigint>;
export declare const text: Codec<string>;
export declare const bytes: Codec<Uint8Array>;
/** A byte string of exactly `size` bytes: a hash, a key. */
export declare function fixed(size: number): Codec<Uint8Array>;
/** A list of one type. */
export declare function list<T>(codec: Codec<T>): Codec<readonly T[]>;
