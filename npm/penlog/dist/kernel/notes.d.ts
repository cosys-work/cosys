/**
 * What a reader works out of a tile and wants again, such as a sketch of its vectors, so that a concept larger than
 * memory is searched without its tiles. Notes are made of one tile alone, which never changes, so they never go stale. The
 * log keeps them beside the tile, and a sealed one keeps them encrypted beside its opened copy, whose key they go with.
 *
 * @module
 */
import type { Engine } from './engine.js';
import type { Closed } from './log.js';
import type { Tile } from './tile.js';
export interface NoteKind {
    /** Says all that the notes depend on beside the tile, since notes of one name are taken for the same. */
    readonly name: string;
    /** The first is read of every tile, and the others when they are asked for. Every program makes the same. */
    readonly make: (tile: Tile) => readonly Uint8Array[];
}
/** A tile that was not read, by its notes. */
export interface Noted {
    readonly id: string;
    /** The rows to read, and those whose content is closed, as a `Part` has them. */
    readonly rows: readonly number[];
    readonly closed?: Closed;
    readonly first: Uint8Array;
}
export interface Notes {
    readonly tiles: readonly Noted[];
    /** Other notes, by the tile and their number. `null` when content was closed meanwhile, so that all has to be asked again. */
    read(asked: readonly (readonly [tile: string, at: number])[]): Promise<Uint8Array[] | null>;
}
/** How the notes of a tile are kept: under which name, and closed how. */
export interface Lock {
    readonly name: string;
    close(plain: Uint8Array, about: string): Uint8Array;
    open(bytes: Uint8Array, about: string): Uint8Array | null;
}
/** Keeps notes in an engine, and the first ones at hand. */
export declare class Notebook {
    private readonly engine;
    private readonly firsts;
    constructor(engine: Engine, memory: number);
    private nameOf;
    /** The first note of each, or `null` where there is none. */
    first(locks: readonly Lock[], kind: string): Promise<(Uint8Array | null)[]>;
    read(asked: readonly (readonly [lock: Lock, at: number])[], kind: string): Promise<(Uint8Array | null)[]>;
    /** Writes all the notes of a tile, or none. */
    write(lock: Lock, kind: string, notes: readonly Uint8Array[]): Promise<void>;
    forget(): void;
}
/** In the clear, as a plain log keeps its tiles. */
export declare const plainLock: (tile: string) => Lock;
