/**
 * Opened tiles kept on this device, so that a sealed log is not opened again each time. Each is
 * encrypted under a key of its own, and the key is in the vault with those of the records. They are made
 * from the log and can be thrown away. They are not part of it, and are never sent.
 *
 * A copy holds what its records say, so it has to go when one of them is redacted or moved. Its key is
 * destroyed in the same step as the record's, and a copy without that record is made at the next read.
 *
 * | key | holds |
 * | --- | --- |
 * | `k/<tile>/<shape>/<state>` | that a copy may have been made of a tile, in that state of its records, and what it leans on |
 * | `i/<tile>` | which records the tile may hold (`filter.ts`) |
 * | `c/<hash of the key>` | the copy, encrypted |
 * | `f/<hash of the key>` | which values and entities it may hold, encrypted |
 * | `n/<hash of the key>/<kind>/<n>` | what a reader noted of it, encrypted (`notes.ts`) |
 *
 * @module
 */
import type { Engine } from './engine.js';
import { type Clue } from './filter.js';
import { Notebook, type Lock } from './notes.js';
import type { Vault } from './vault.js';
/** An opened tile, and the rows in it whose record was redacted. */
export interface Copy {
    readonly bytes: Uint8Array;
    readonly redacted: readonly number[];
    readonly leans?: Leans;
}
/**
 * What the copy of a tile took from other tiles, when some of its records hold only what changed (`wholes.ts`). It holds what those
 * records say too, so it goes when one of them is closed.
 */
export interface Leans {
    /** The records in other tiles that its own were made from. */
    readonly from: readonly string[];
}
/** What a reader looks for. A tile without it can be left out. */
export interface Sought {
    readonly clues?: readonly Clue[];
    readonly entities?: readonly string[];
}
/** Parts of bytes in one, each led by its length. */
export declare function joined(parts: readonly Uint8Array[]): Uint8Array;
export declare function split(bytes: Uint8Array): Uint8Array[];
/** How the notes of a copy are kept: closed with its key, so that they go when it does. */
export declare const lockOf: (key: Uint8Array) => Lock;
export declare class Copies {
    private readonly engine;
    private readonly vault;
    /** The names of the copies of each tile, `<shape>/<state>`, as far as this program knows. */
    private known;
    private readonly contents;
    readonly notebook: Notebook;
    constructor(engine: Engine, vault: Vault, memory: number);
    private names;
    /** The keys of these tiles' copies, for those that have one in this shape. */
    keys(tiles: readonly string[], shape: string): Promise<Map<string, Uint8Array>>;
    /** The tiles, of those whose keys these are, that cannot hold what is sought. */
    without(keys: ReadonlyMap<string, Uint8Array>, sought: Sought): Promise<Set<string>>;
    read(keys: ReadonlyMap<string, Uint8Array>): Promise<Map<string, Copy>>;
    /**
     * Keeps a copy. Its name is written before its key is, so that a key never stands under a name that
     * `stale` does not find. Gives that name.
     */
    keep(tile: string, name: string, ids: readonly string[], copy: Copy, records: Iterable<{
        readonly entity: string;
        readonly body: unknown;
    }>): Promise<void>;
    /** The tiles with copies that may hold one of these records, and what those copies are called and lean on. */
    holding(ids: ReadonlySet<string>): Promise<Map<string, ReadonlyMap<string, Leans | undefined>>>;
    /** Destroys the keys of these copies. What is left of them opens for nobody. */
    destroy(tile: string, names: readonly string[]): Promise<void>;
    forget(): void;
}
