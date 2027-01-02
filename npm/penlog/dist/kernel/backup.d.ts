/**
 * Copies of a sealed log with its keys, in a store that is not trusted: a folder, a disk or a server. The
 * log's tiles never change, so each is kept once. The keys are on sheets like those of a mailbox. Each call of
 * `SealedLog.backUp` adds a **generation**, a list of the tiles and sheets that it stands for.
 *
 * A generation has no key that was destroyed or had moved on when it was made. Older ones may, and are taken away after
 * 31 days, so that is how long something that was erased can still be got back, by mistake or on purpose. A receipt for an
 * erasure says so (`receipts.ts`).
 *
 * The store sees how many tiles, sheets and generations there are, their sizes, and when each generation was made.
 *
 * `backup.rs` in the crate writes the same bytes, and `vectors/backup.json` holds both to it.
 *
 * @module
 */
import type { Pulled } from './log.js';
import { type Keeper, type Side } from './mailbox.js';
/** How many days a backup may keep what was erased, unless it is told otherwise. */
export declare const BACKUP_DAYS = 31;
/** What a call of `SealedLog.backUp` did. */
export interface BackedUp {
    /** Tiles that were new to it. */
    readonly tiles: number;
    /** Keys that are in the new generation. */
    readonly keys: number;
    /** Keys that the last generation had and this one does not, since they were destroyed or moved on. */
    readonly dropped: number;
    /** Old generations that were taken away. */
    readonly ended: number;
}
/** What a generation gave to a log. */
export interface Restored {
    readonly at: number;
    readonly pulled: Pulled;
    /** Keys that came in. */
    readonly keys: number;
}
/**
 * Where a log is backed up to, and the key that seals it. Keep that key where the devices are not: on paper, or with
 * somebody else. Whoever has it and the store can read everything.
 *
 * One program at a time may back up to a store.
 */
export declare class Backup {
    private readonly keeper;
    private readonly tiles;
    private readonly sheets;
    private readonly generations;
    /** How many days a generation stays once a newer one is there. */
    readonly days: number;
    constructor(keeper: Keeper, key: Uint8Array, options?: {
        readonly days?: number;
    });
    /** When each generation was made, the oldest first. */
    list(): Promise<number[]>;
    /**
     * Reads all of a generation, the newest when no time is given, and says what it holds. It throws when something is missing
     * or damaged. A backup that was never read is a hope: call this now and then.
     */
    check(at?: number): Promise<{
        readonly at: number;
        readonly tiles: number;
        readonly keys: number;
    }>;
    /** @internal `SealedLog.backUp` calls it. */
    save(side: Side, at: number): Promise<BackedUp>;
    /** @internal `SealedLog.restore` calls it. */
    restore(side: Side, at?: number): Promise<Restored>;
    /** Takes away the generations that are too old, and what only they stood for. The one just made always stays. */
    private end;
    private generation;
    private newestThatOpens;
    private read;
    private tile;
    private sheet;
}
