/**
 * The log: MACER records in, MACER records out, kept as tiles. It is a `Store` in PrismQL's sense, so
 * PrismQL runs over it unchanged.
 *
 * Every write adds entries and none changes one:
 *
 * | key | holds |
 * | --- | --- |
 * | `t/<tile>` | a tile's bytes |
 * | `f/<tile>` | which values its records may hold (`filter.ts`) |
 * | `b/<piece>` | a piece of a file, encrypted (`files.ts`) |
 * | `w/<tile>/<kind>/<n>` | what a reader noted of a tile (`notes.ts`). It can be made again, and is not copied to another store |
 * | `x/<tile>` | that the tile was taken, so it is not fetched again |
 * | `h/<sheet>` | which keys are on a sheet in a mailbox: the first 8 bytes of each step (`mailbox.ts`) |
 * | `m/<concept>/<tile>` | what this device worked out about a tile: counts, zones, repeats |
 * | `v/<concept>/<tile>` | that larger tiles now hold this tile's records |
 * | `r/<record>` | where a record is |
 * | `n/<number>` | what one write brought: tiles, or keys for records. Numbers have no gaps |
 * | `s/<name>` | the point in the log that a snapshot names |
 * | `e/<entity>/<concept>/<record>`, `l/<target>/<role>/<record>` | the records of an entity, unless it is empty, and those that point at a target |
 *
 * `r/<record>` is written with the record, so a record has one home, whichever program wrote it first.
 *
 * @module
 */
import { PenError, type Rec } from '@cosys/meta';
import { type Scan, type Store } from '@cosys/prismql';
import type { Engine } from './engine.js';
import { type Clue } from './filter.js';
import { type Interest, type Lack, type Takes } from './interest.js';
import { type NoteKind, type Notes } from './notes.js';
import type { Remote, TileSource } from './remote.js';
import type { Content } from './sealed.js';
import { type Shapes, type Tile } from './tile.js';
/** PrismQL's own records, which every log keeps open. A sealed one reads them once their author's signature is held too. */
export declare const OPEN: ReadonlySet<string>;
/** Lowest and highest value allowed, either of them open. */
export type Range = readonly [low: number | null, high: number | null];
/** Ranges by path. A record without a number at the path is outside every range of it. */
export type Ranges = Readonly<Record<string, Range>>;
/**
 * What a scan of a log asks for: PrismQL's conditions, and ranges that numbers in the record have to lie in.
 */
export interface LogScan extends Scan {
    readonly ranges?: Ranges;
}
/** Said by a door of a record that what is held now does not allow, such as before its grant has come. */
export declare const NOT_YET: unique symbol;
/** What a door says of a record: `null` lets it in, a text says why it never may, and `NOT_YET` has it wait. */
export type DoorAnswer = string | null | typeof NOT_YET;
/** A door said `NOT_YET`. The same record may be let in later. */
export declare class NotYetError extends PenError {
}
/** What a `Log` is opened with. Only `engine` and `door` are required. */
export interface LogOptions {
    readonly engine: Engine;
    /**
     * Judges every record before it is written, whether it was appended here or pulled from a remote.
     * Every device has to answer alike on the same records, or they come to hold different logs.
     */
    readonly door: (r: Rec) => DoorAnswer;
    /**
     * Reads what a record of this concept holds, as a sealed log's does (`kindsOf`), after the door has let its author in. A
     * record is kept as it was given, since its id was made of that, so one that is read as something else is refused: a
     * default that was filled in, say. Give `append` what the kind reads. A concept it does not know waits, and a later
     * version that knows it takes it at the next pull. Without this, records hold what they are given.
     */
    readonly content?: (concept: string, content: Content) => Content | null;
    /**
     * What to take from others, everything when absent. A tile comes whole, with whatever else is in it, and
     * what is appended here is kept either way. It may be widened when the log is next opened, and the next
     * pull then lists each source whole once.
     */
    readonly interest?: Interest;
    /** Which fields of a concept's body get a packed column in the tiles this device writes. */
    readonly shapes?: Shapes;
    /**
     * How many bytes of tiles to keep in memory, 64 MB when absent. A search is slow when it does not fit
     * all that it looks through: 100,000 vectors of 128 numbers take about 60 MB, and their records more.
     */
    readonly memory?: number;
    /** Whether to keep beside each tile which values it may hold, for searches by value. Yes when absent. */
    readonly filters?: boolean;
}
/**
 * The role of a ref to the record that this one was made from: an embedding, a transcript, a small
 * picture. It says something of the other's content, so a redaction or a move of that one reaches it.
 */
export declare const MADE_FROM = "made-from";
/** The role of a ref to a record that this one takes the place of. */
export declare const SUPERSEDES = "supersedes";
/** A tile a reader should read, and the rows to read in it: those that no other tile gives. */
export interface Part {
    readonly tile: Tile;
    readonly rows: readonly number[];
    /**
     * Rows whose record exists and whose body cannot be read: no key has come yet, the record was
     * redacted, or its key moved to someone else. They are kept out of `rows`, so a reader of content never takes one for an empty body.
     */
    readonly closed?: Closed;
}
/** The rows of a tile whose content cannot be read, by the reason why. */
export interface Closed {
    readonly sealed: readonly number[];
    readonly redacted: readonly number[];
    readonly moved: readonly number[];
    /** Opened, and not what a record of its concept holds. */
    readonly invalid: readonly number[];
}
/** All the closed rows of a part, whatever the reason. None when nothing in it is closed. */
export declare const closedRows: (closed: Closed | undefined) => number[];
/** The records an answer went without because their content was taken away, by id. */
export interface Lost {
    /** Redacted: nobody can read them again. Only grows. */
    readonly redacted: readonly string[];
    /** Their key moved to another owner, and has not been handed to this device since. */
    readonly moved: readonly string[];
}
/** What the readers of user space need: a `Log`, or a `SealedLog` opened with the keys held here. */
export interface Readable {
    /**
     * The tiles of these concepts, all of them when absent. One that cannot hold a record inside the
     * ranges and with the clues may be left out, so the caller still tests each record.
     */
    parts(concepts?: readonly string[], ranges?: Ranges, clues?: readonly Clue[]): Promise<Part[]>;
    /**
     * The records of these entities, by an index. `null` when they are so many that reading every tile is
     * quicker. A log that cannot tell whose a record is has no such index.
     */
    partsAbout?(concept: string, entities: readonly string[]): Promise<Part[] | null>;
    partsOf(ids: readonly string[]): Promise<Part[]>;
    scan(s: LogScan): Promise<Rec[]>;
    /** The records of a concept that were redacted or moved away. A log that seals nothing has none. */
    lostOf?(concept: string): Promise<Lost>;
    /** Calls back when content that was readable is no longer, so that no copy of it is kept. */
    onLost?(forget: () => void): void;
    /**
     * The tiles of a concept by the notes of this kind, made for those that have none yet. `null` when the tiles fit in memory, or
     * notes cannot be kept: `parts` is the way then.
     */
    notes?(concept: string, kind: NoteKind, ranges?: Ranges): Promise<Notes | null>;
}
/** What a pull can be given besides the source and the place to go on from. */
export interface PullOptions {
    /** Told after each share that was taken in, of the tiles this pull is after. */
    readonly progress?: ((now: {
        readonly done: number;
        readonly of: number;
    }) => void) | undefined;
}
/**
 * What a pull brought. A tile that was refused or has to wait does not stop the others, so look at all three
 * lists.
 */
export interface Pulled {
    /** Records that were not held before. */
    readonly taken: number;
    /** Tiles that were turned away whole, and why. */
    readonly refused: readonly {
        readonly name: string;
        readonly why: string;
    }[];
    /** Tiles that hold a record the door does not allow yet. The next pull asks for them again. */
    readonly waiting: readonly string[];
    /**
     * What this log takes and the source does not, so that finding none of it there says nothing. Absent
     * when the source does not say what it takes.
     */
    readonly lacks?: Lack;
    /** What to give the next pull from the same source, so that it asks only for what came since. */
    readonly place: Place;
}
/**
 * How far a log has read a source. It is plain JSON, and may be kept anywhere: one that no longer fits the
 * source or this log, after either was restored from a backup, costs a full list and misses nothing.
 */
export interface Place {
    /** The source's point, or `null` to be given everything. */
    readonly of: string | null;
    /** This log's own point when it had read that far. */
    readonly here: string | null;
    /** Names to ask for again: they could not be read yet, or were refused. */
    readonly again: readonly string[];
    /** What this log took by then. The place is good for this and for any interest it contains. */
    readonly interest: Takes;
}
interface Since {
    readonly at: number;
    readonly tiles: string[];
    readonly keys: (readonly [number, readonly string[]])[];
}
/** The log as it stood at a point. */
export interface Past extends Required<Pick<Readable, 'parts' | 'partsAbout' | 'partsOf' | 'scan'>> {
    /** The tiles that `parts` would give, not yet read. */
    found(concepts?: readonly string[], ranges?: Ranges): Promise<Named[]>;
    /** Its tiles not yet `seen`, as `Log.unread` gives a log's. */
    unread(seen: ReadonlySet<string>, concepts?: readonly string[]): AsyncIterable<Part>;
    /** The ids of its records. `orderOf` tells from them whether it contains what another device held. */
    ids(): Promise<Set<string>>;
}
/** A tile that is named and not read yet, with the rows to read in it. */
export interface Named {
    readonly id: string;
    readonly concept: string;
    readonly rows: readonly number[];
    /** Its bytes in the store. */
    readonly size: number;
}
/** What a tile says of a row without putting its record together: whether the scan can want it. */
export declare const mayScan: (s: Scan) => ((tile: Tile, at: number) => boolean);
/**
 * Whether a row's numbers lie in all of these ranges. A row with no number at one of the paths does not pass.
 */
export declare const inRanges: (tile: Tile, at: number, ranges: Ranges) => boolean;
/**
 * A log whose records are kept as they are given, neither encrypted nor signed. It is PrismQL's store as
 * well. `PenLog.open` makes one when it is given no vault, and `SealedLog` is the one whose records can be
 * redacted.
 */
export declare class Log implements Store, Readable {
    /** Its records are open, where a `SealedLog`'s are encrypted and signed. */
    readonly sealed: false;
    /** This log as PrismQL's store. PrismQL takes the log itself and finds it. */
    readonly store: Store;
    /** PrismQL's `delete` needs a request in every log. */
    readonly endsAtRequest = true;
    private readonly watchers;
    private readonly engine;
    private readonly door;
    private readonly content;
    readonly shapes: Shapes;
    private readonly filters;
    /** What this log takes from others, or `null` for everything. */
    readonly interest: Takes;
    private readonly wants;
    private readonly cache;
    private readonly memory;
    private readonly notebook;
    private last;
    /** The highest number known to be written, and whether it was the last when we looked. */
    private number;
    private sure;
    /** The highest number that another program may have written. */
    private others;
    /** For each tile, the write that brought it: known from the first time somebody asks for the past, up to `broughtTo`. */
    private readonly brought;
    private broughtTo;
    private readonly writes;
    constructor(options: LogOptions);
    /**
     * Adds records, all or none. One already held is a no-op. A different record under a held id, or a
     * record the door refuses, is a `PenError`. Records given together share a tile, so give many. Calls
     * made while another is being written are written together, and each still succeeds or fails alone.
     */
    append(records: readonly Rec[]): Promise<void>;
    /** Why a record may not come in, by its door and then by what it holds, or `null`. What is refused for good comes first. */
    private judged;
    /** Writes what several callers gave, in one write. One with a conflict fails, and the others do not. */
    private writeAll;
    /** Writes entries with the next number, which says what they brought. */
    private writeNumbered;
    /** The number of the last write, or 0. Numbers have no gaps, so it is found by halving. */
    private lastNumber;
    /**
     * Whether another program wrote something after the write with this number. It costs one look for the number after the last.
     * @internal
     */
    isBehind(at: number): Promise<boolean>;
    /** Changes with what is held, whichever program wrote it: every write that brings a record or a key has a number. */
    readonly mark: () => Promise<string>;
    /** The ids of the records that came after a mark, or `null` when a key came too, or a tile of them is not here. */
    idsSince(mark: string): Promise<string[] | null>;
    /** Calls `changed` after each write that came through this log, and gives a function that stops it. */
    readonly onChange: (changed: () => void) => (() => void);
    readonly addedSince: (mark: string) => Promise<readonly Rec[] | null>;
    /** The writes after one number, up to another. */
    private writesOf;
    /**
     * The number a point stands for, or `null` when it is not in this log's past.
     * @internal
     */
    numberOf(point: string | null): Promise<number | null>;
    /** Learns which write brought each tile, up to this one. */
    private bringUp;
    /**
     * The number of the write that a point names. To ask for a point that is not in this log is an error.
     * @internal
     */
    numberAt(point: string | null): Promise<number>;
    /**
     * The number of the write that brought each of these records. One that is not held is left out.
     * @internal
     */
    cameAt(ids: readonly string[]): Promise<Map<string, number>>;
    /**
     * The records that the writes after a number brought, and those that keys came for.
     * @internal
     */
    touchedSince(n: number): Promise<Rec[]>;
    /**
     * Notes that keys came for these records, so that whoever follows the log looks at them again.
     * @internal
     */
    noteKeys(records: readonly string[]): Promise<number>;
    /**
     * The number of the last write, and what the writes after another number brought: tiles, and by the number of its write each
     * list of records that keys were named for.
     * @internal
     */
    since(after: number | null): Promise<Since>;
    /** The point this log has reached, or `null` when nothing was written yet. It means nothing to another log. */
    point(): Promise<string | null>;
    /**
     * The point of the write with this number.
     * @internal
     */
    pointAt(n: number): Promise<string | null>;
    /**
     * Names the point this log has reached, and gives it. Nothing is copied: tiles never change, so the
     * snapshot and the log share them. A name is given once.
     */
    snapshot(name: string): Promise<string | null>;
    /** Every snapshot's point, by its name. */
    snapshots(): Promise<Map<string, string | null>>;
    /**
     * The log as it stood at a point: the records held here by then, and none that came after. Its reading
     * goes on unchanged while the log is written to and cut.
     */
    asOf(point: string | null): Promise<Past>;
    /**
     * Packs a concept's small tiles into large ones, in the order of their stamps. No record is added
     * and nothing is erased: the small tiles stay, marked as covered, and are no longer read in a scan.
     */
    cut(concept: string): Promise<void>;
    private cutThese;
    scan(s: LogScan): Promise<Rec[]>;
    /** `among` holds the tiles that had come by a point in the past. Without it the log is read as it is now. */
    private scanIn;
    /** The tiles to read for these concepts (all of them when absent), without those the ranges rule out. */
    parts(concepts?: readonly string[], ranges?: Ranges, clues?: readonly Clue[]): Promise<Part[]>;
    private partsIn;
    /** As `Past.found`, of the log as it is now. */
    found(concepts?: readonly string[], ranges?: Ranges): Promise<Named[]>;
    private foundIn;
    notes(concept: string, kind: NoteKind, ranges?: Ranges): Promise<Notes | null>;
    /** These tiles, by their ids. */
    tiles(ids: readonly string[]): Promise<Tile[]>;
    /** The tiles not yet `seen`, by id and one at a time: what a copy kept elsewhere has yet to take in. */
    unread(seen: ReadonlySet<string>, concepts?: readonly string[]): AsyncGenerator<Part>;
    private unreadIn;
    /** Where these records are, for a reader that knows their ids. A record not held is left out. */
    partsOf(ids: readonly string[]): Promise<Part[]>;
    private partsOfIn;
    partsAbout(concept: string, entities: readonly string[]): Promise<Part[] | null>;
    private partsAboutIn;
    /** The ids an index names for the scan, or `null` when only the concepts narrow it. None names the empty entity. */
    private idsOf;
    /** Where these records are: the tile, and the rows in it. */
    private places;
    private held;
    /** The tiles whose records no larger tile covers. */
    private live;
    private open;
    private load;
    /** Sends the remote every tile whose records it may lack. Safe to repeat, and to stop halfway. */
    push(remote: Remote): Promise<{
        readonly sent: number;
    }>;
    /**
     * The tiles whose records a store with these may lack, in the order of their names as in the crate.
     * @internal
     */
    unsent(there: (tile: string) => boolean): Promise<string[]>;
    /** @internal */
    bytesOf(id: string): Promise<Uint8Array>;
    /**
     * The last tile that came, and the point of the last write, which may have brought only keys.
     * @internal
     */
    newest(): Promise<{
        readonly tile: string | null;
        readonly point: string | null;
    }>;
    /**
     * Notes the names under which a mailbox has tiles that are held here, so that they are not fetched back, and what is on
     * sheets of its keys.
     * @internal
     */
    noteSent(names: readonly string[], sheets: ReadonlyMap<string, Uint8Array>): Promise<void>;
    /**
     * What was noted of these sheets, or `null` for one that was not.
     * @internal
     */
    onSheets(names: readonly string[]): Promise<(Uint8Array | null)[]>;
    /**
     * This log as a source for another device, which asks for what follows the point it last had. The app
     * carries the questions and answers between the two, and decides who may ask.
     */
    served(): TileSource & Required<Pick<TileSource, 'since'>>;
    /** The tiles with something in them that an interest takes, of those given or of all to be read now. */
    private namesFor;
    /**
     * Takes every tile this device has not seen: a union, so devices that pull from each other in any
     * order come to hold the same records. A tile is taken whole or refused whole. With the `place` that the
     * last pull from this source gave, only what came since is asked for.
     *
     * The newest come first, so that a new device has something to show early. Where the door lets some wait for what is
     * older, the rest is taken from the oldest on, and those that waited are asked for once more.
     */
    pull(remote: TileSource, place?: Place, options?: PullOptions): Promise<Pulled>;
    /** @internal Each share is taken in by `share`, and nothing else is done in it: no wait for the source. */
    pullInShares(remote: TileSource, place: Place | undefined, { progress }: PullOptions, share: (take: () => Promise<void>) => Promise<void>): Promise<Pulled>;
    /**
     * Takes tiles that arrived together in one write, since each write waits for the disk. Each is still
     * taken or refused alone: the results are the number of new records, or why there are none.
     */
    private take;
    /** Notes that tiles had nothing for this log, so that a source that is listed whole is not read again. */
    private passOver;
    private pack;
    private readonly filterFor;
    private entriesOf;
    private metaOf;
    /**
     * One write at a time here. Another program on the same store may still write first, which the
     * engine refuses with a `PenError`: the work is then done again from what is held now, and a
     * conflict that is real comes back the same.
     */
    private exclusive;
}
/**
 * Copies a log's whole store into another engine, such as from the one an app came with to one chosen
 * later. Stop writing to the old store first. Safe to repeat after it was cut short: what is there is
 * left, and an entry that differs is a `PenError`. The old store is not touched, and a `SealedLog`'s keys
 * are in its vault, which stays where it is.
 */
export declare function copyStore(from: Engine, to: Engine): Promise<{
    readonly copied: number;
}>;
export {};
