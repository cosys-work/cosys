export interface RotationFields {
    /** A ULID, made where the record was signed. */
    readonly id: string;
    /** The key that stops signing, lowercase hex. */
    readonly from: string;
    /** The key that signs for her from now on, lowercase hex. */
    readonly to: string;
    readonly at: string;
}
export interface RotationRow extends RotationFields {
    /** The old key's signature: it speaks for her. */
    readonly fromSignature: string;
    /** The new key's signature: she holds it. */
    readonly toSignature: string;
}
export interface RotationChain {
    /** The keys in order, the paired key first and the key in force last. */
    readonly keys: readonly string[];
    /** When each key after the first took over, by key. */
    readonly since: ReadonlyMap<string, string>;
    /** The key in force now. */
    readonly current: string;
    /** Whether the chain stopped at a key that named two successors. */
    readonly forked: boolean;
    /** When it did: the earlier date of the records that disagree. Null when it did not. */
    readonly forkedAt: string | null;
}
/** A rotation record, signed by the old key's seed and the new key's. */
export declare function signRotation(fromSeed: Uint8Array, toSeed: Uint8Array, fields: {
    readonly id: string;
    readonly at: string;
}): RotationRow;
/** Whether a record is well formed and both its keys signed it. Never throws. */
export declare function verifyRotation(row: RotationRow): boolean;
/**
 * Her chain from the key a receiver paired with, the same in any order and however often a record
 * arrives. Records that do not verify are passed over; a key that names two successors ends the
 * chain there; a record that would loop back to a key already on the chain is passed over.
 */
export declare function foldRotations(rows: readonly RotationRow[], paired: string): RotationChain;
/**
 * Whether a row signed by `signer` and stamped `at` is hers under the chain: signed by the key in
 * force, or by an earlier key no later than the rotation that retired it, or by the key a fork
 * stopped at no later than the fork. A row an old key signed
 * after it was retired is not, since anyone holding the old key could still sign.
 */
export declare function signedInChain(chain: RotationChain, signer: string, at: string): boolean;
