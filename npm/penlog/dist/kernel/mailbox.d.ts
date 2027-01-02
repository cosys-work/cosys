/**
 * One person's own devices, passing a log to each other through a store that none of them has to trust
 *. It keeps two things, both sealed under a key that only those devices have:
 *
 * - **tiles**, under the names and bytes that `encrypted` gives them;
 * - **key sheets**, each with the keys of some records. A sheet never changes. When one of its records is redacted, a
 *   sheet without that key is put beside it and the old one is removed, so the key leaves the store too.
 *
 * `mailbox.rs` in the crate is the same, step for step: a device in either language leaves the same bytes, in the same
 * order, and can go on with what the other left. `vectors/mailbox-steps.json` holds both to it.
 *
 * The keeper sees how many tiles and sheets there are, their sizes and when they came. One that kept a copy of a removed
 * sheet still cannot open it. Whoever has both that copy and the person's key can.
 *
 * The key is either one that the devices were given, or one that they hand to each other, so that a device that is out
 * reads nothing newer (`ring.ts`).
 *
 * @module
 */
import type { Place, Pulled, PullOptions } from './log.js';
import { type Tail, type TileSource } from './remote.js';
import { type Device } from './ring.js';
/** What the name of a key sheet begins with. A tile's name is hex and never has it. */
export declare const SHEET = "k-";
/** Keys in one sheet, at most. */
export declare const ON_A_SHEET = 1024;
/** A store that keeps bytes under names and can forget them: `couchKeeper`, `s3Keeper`, or one of the app's. */
export interface Keeper {
    list(): Promise<string[]>;
    /** The names that came after a point and are still there. One that keeps no such order leaves this out and is listed whole. */
    since?(after: string | null): Promise<Tail>;
    get(name: string): Promise<Uint8Array | null>;
    /** Whether it has the name. Every sync asks it once, so one that can say so without sending the bytes should. */
    has?(name: string): Promise<boolean>;
    /** Keeps bytes under a name. The same name is only ever given the same bytes, so writing it again changes nothing. */
    put(name: string, bytes: Uint8Array): Promise<void>;
    /** Forgets a name and its bytes. One that is not there is no error. */
    remove(name: string): Promise<void>;
}
/** How far a log has read a mailbox. It is plain JSON. As with a `Place`, losing it costs a full read and misses nothing. */
export interface Reached {
    readonly place: Place;
    /** Sheets to read again, since a record they name was not held yet. */
    readonly sheets: readonly string[];
    /**
     * Sheets that need not be read when they are next listed: those that this device left itself, and for a mailbox
     * that is listed whole each time, those it has read.
     */
    readonly known: readonly string[];
    /** How many moves of keys the log had when the sheets were last tidied. */
    readonly moves: number;
    /** The point of this log up to which the mailbox has every tile, so that only what came since is compared. */
    readonly left: string | null;
    /** The name there of one of the last of those tiles. While the mailbox has it, it is taken to have the others. */
    readonly mark: string | null;
    /** How many calls ago the mailbox was compared whole. */
    readonly sinceWhole: number;
    /** The hand-overs of keys that were found there, for devices that each have a key of their own. */
    readonly rings?: readonly string[];
}
/** What passed between a log and a mailbox. */
export interface Synced {
    /** What came in. A sheet that these devices did not write is among what was refused. */
    readonly pulled: Pulled;
    /** Keys that came in. */
    readonly keys: number;
    /** Tiles that went out. */
    readonly sent: number;
    /**
     * `waits` when no other device has handed this one a key yet, or it does not know who belongs. `out` when it does not
     * belong any more. Neither leaves anything.
     */
    readonly standing: 'in' | 'waits' | 'out';
    /** What to give the next call. */
    readonly reached: Reached;
}
type Keys = ReadonlyMap<string, Uint8Array>;
/** Keys that open what they are named after, each with its record. */
export type Fitting = Map<string, {
    readonly record: string;
    readonly key: Uint8Array;
}>;
type Sheets = ReadonlyMap<string, Uint8Array>;
/** What a sync asks of its log. `SealedLog` answers. */
export interface Side {
    pull(source: TileSource, place: Place | undefined, options: PullOptions, between: () => Promise<void>): Promise<Pulled>;
    /** Those of these keys that open what they are named after, and the names of the others. */
    fitting(keys: Keys): Promise<{
        readonly good: Fitting;
        readonly refused: readonly string[];
    }>;
    /** Puts these keys in the vault in one write, and names them. */
    putAway(keys: Fitting): Promise<readonly string[]>;
    /** Which of these names of keys no longer open anything, and which cannot be told yet. */
    gone(steps: readonly string[]): Promise<{
        readonly gone: string[];
        readonly unknown: string[];
    }>;
    /** Every step that `gone` may call gone. */
    closedSteps(): Promise<ReadonlySet<string>>;
    /** How many moves of keys count here. It only grows. */
    moves(): number;
    holdsAll(keys: Keys): Promise<boolean>;
    /** The tiles that came since a point, and the point now. `null` when the point is none of this log's. */
    cameSince(point: string): Promise<{
        readonly tiles: string[];
        readonly point: string | null;
    } | null>;
    /** The last tile that came, and the point of the last write, which may have brought only keys. */
    newest(): Promise<{
        readonly tile: string | null;
        readonly point: string | null;
    }>;
    /** The tiles whose records a store that has these may lack. */
    unsent(there: (tile: string) => boolean): Promise<string[]>;
    countOf(tile: string): Promise<number>;
    bytesOf(tile: string): Promise<Uint8Array>;
    /** The keys held of the records in these tiles, and of those that moves in them name. */
    keysIn(tiles: readonly string[]): Promise<Keys>;
    /** Notes the names under which a mailbox has tiles that came from here, and what is on its sheets. */
    noteSent(names: readonly string[], sheets: Sheets): Promise<void>;
    onSheets(names: readonly string[]): Promise<(Uint8Array | null)[]>;
}
export declare const isTile: (name: string) => boolean;
export declare const isSheet: (name: string) => boolean;
/** The step that names each key, and the key: 64 bytes for each, in the order of the names. */
export declare function writeSheet(keys: Keys): Uint8Array;
export declare function readSheet(sheet: Uint8Array): Map<string, Uint8Array> | null;
/** A person's mailbox: a keeper, and the key that the person's devices share or this device's own. */
export declare class Mailbox {
    private readonly keeper;
    private readonly ring;
    /** By key, in hex. */
    private readonly covers;
    /** What to seal with. A device that was handed no key has none. */
    private own;
    constructor(keeper: Keeper, key: Uint8Array | Device);
    /**
     * Takes a store that nobody uses, and says whether it is this person's now. Two people in one store would each
     * find the other's tiles refused, and its keeper would see that they belong together. A device with a key of its own
     * finds it taken until another has handed it a key.
     */
    claim(): Promise<boolean>;
    private coversFor;
    /** Reads the hand-overs among these names, and gives those that are there. */
    private open;
    /** Settles what to seal with from now on, and hands it to the devices that lack it. */
    private settle;
    /** The names that a tile may be kept under, the one that it gets now first. */
    private namesOf;
    private nameOf;
    private opened;
    /** @internal Brings `side` and this mailbox level. `SealedLog.sync` calls it. */
    level(side: Side, before: Reached | undefined, options: PullOptions): Promise<Synced>;
    /** The keys of a sheet, `null` for one that is gone, and `'strange'` for one that these devices did not write. */
    sheet(name: string): Promise<Map<string, Uint8Array> | 'strange' | null>;
    private putSheet;
    private has;
    /**
     * Takes every key that was redacted or has moved on out of the sheets. Gives the sheets that it put there with
     * a key that is not held here: its record has not come, or the sheet came after this device had read the others.
     */
    private tidy;
    /** Leaves these tiles, each after the keys of its records, so that whoever finds the one finds the other. */
    private leave;
}
/** In memory, for tests. */
export declare function memoryKeeper(): Keeper;
export {};
