/**
 * An engine under the log that leaves only ciphertext on the disk, in the layout
 * of the crate `cosys-penlog`; `vectors/disk.json` holds the two to it. A reader of the log may see a
 * record's concept, author, stamp and refs. Someone who took the disk, or runs the server, is no reader.
 *
 * Each entry is kept under hashes in place of its key, and its real key is sealed beside its value. What
 * still shows is how many entries there are, their sizes in steps of 64 bytes, and which keys begin alike.
 *
 * @module
 */
import type { Engine } from './engine.js';
/**
 * Any engine, with all it holds encrypted under one key of 32 bytes. A store that is new takes the key
 * given, and one that is not refuses any key but its own. The key belongs in the system's keystore: without
 * it nothing in the store can be read again.
 */
export declare function encryptedEngine(options: {
    readonly under: Engine;
    readonly key: Uint8Array;
}): Promise<Engine>;
