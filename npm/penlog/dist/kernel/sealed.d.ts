/**
 * A log whose records can be redacted. Each record's instance data, its entity and its
 * body, is sealed under a key of its own; the key is in a vault and the sealed record is in the log.
 * What MACER says of the record stays readable: its concept, author, stamp and refs.
 *
 * A key belongs to someone. Moving it is a record that names its next owner. It ends the reading of
 * everyone who had the key, until the next owner hands it out again, so the vault keeps a key under the
 * step that gave it. A redaction is the move to the null group, which nobody is in. The move is added,
 * the key is destroyed, and nothing is taken out of the log: whoever knew that the record exists still
 * does, and learns that it was moved or redacted.
 *
 * Content is opened in memory only. Tiles, and all that leaves the device, hold it sealed.
 *
 * @module
 */
import { type Rec } from '@cosys/meta';
import { type Store } from '@cosys/prismql';
import type { NoteKind, Notes } from './notes.js';
import type { Engine } from './engine.js';
import type { Clue } from './filter.js';
import { type LogScan, type Lost, type Part, type Past, type Place, type Pulled, type PullOptions, type DoorAnswer, type Ranges, type Readable } from './log.js';
import type { Interest } from './interest.js';
import type { BackedUp, Backup, Restored } from './backup.js';
import type { Mailbox, Reached, Synced } from './mailbox.js';
import type { Remote, TileSource } from './remote.js';
import { type NativeCheck, type Signer } from './signed.js';
import { type Shapes, type Tile } from './tile.js';
import { type StolenKeys } from './stolen.js';
import type { Vault } from './vault.js';
import { Wholes } from './wholes.js';
/** The record that moves a key. It points at the record in `moves`, and in `under` at the step it follows. */
export declare const KEY_MOVE = "key-move@1";
/** The record that signs a commitment. PrismQL names a commitment by its content, without a signature. */
export declare const SIGNATURE = "signature@1";
/** A record before it is sealed. The log's signer is its author, and its id is known once it is signed. */
export type Draft = Omit<Rec, 'id' | 'author'>;
/** What a record is about and what it says: the part that is sealed. */
export type Content = Pick<Rec, 'entity' | 'body'>;
/**
 * What a redaction or a move of keys reached. When `left` is not empty, some content made from those records
 * can still be read.
 */
export interface Moved {
    /** The records whose key was moved now, with those made from them. */
    readonly moved: readonly string[];
    /** Records made from them that this signer could not move, so their content is still there. */
    readonly left: readonly string[];
    /**
     * New records, each with what a version read as that holds only what changed since one of them, so that it can still be read. Hand
     * their keys to whoever reads that version.
     */
    readonly kept: readonly string[];
}
/**
 * What a `SealedLog` is opened with. `engine`, `vault`, `door` and `content` are required, and `kindsOf`
 * gives the last of them.
 */
export interface SealedLogOptions {
    readonly engine: Engine;
    readonly vault: Vault;
    /** Who writes here. Without one the log can be read, pulled and pushed, and not written to. */
    readonly signer?: Signer;
    /**
     * Judges every record before it is written, as `Log`'s door does. Its signature has been
     * checked by then, so what is left is whether that key may write this. It sees a sealed record as
     * a stranger would, with no entity and no content.
     */
    readonly door: (r: Rec) => DoorAnswer;
    /**
     * Reads what a record of this concept holds, and gives back only what it has read: a schema's `parse`, say. It throws for what
     * it does not accept, and gives `null` for a concept it does not know. It is asked before a record is sealed here, and of
     * one that was sent when its key opens it, since until then nobody here can see inside. What it does not read
     * is never written, and never given to a reader.
     *
     * It must read what it gave back as the same again. What a concept holds stays as it is under
     * that name, version and all, so that every device says the same: for another shape, begin `reading@2`.
     */
    readonly content: (concept: string, content: Content) => Content | null;
    /**
     * The concepts whose records are written open: signed, with their entity and body for anyone to read who has the tile.
     * `kindsOf` gives them, from the kinds that say `plain`. A record of any other is encrypted. **An open record can never be
     * redacted**, since there is no key to destroy. It says how records are written here from now on, and nothing of those
     * that are held or arrive: each is read by what it is.
     */
    readonly plain?: ReadonlySet<string>;
    /**
     * The concepts whose records may hold only what changed since the version they replace (`withDiffs`), each with the reader of a whole
     * body. `kindsOf` gives them. Whoever reads the log gets such a record whole. Where the version that it was made of is closed or
     * has not come, it is closed in the same way.
     */
    readonly diffs?: ReadonlyMap<string, (body: unknown) => unknown>;
    /**
     * What to take from others, as `Log`'s. A sealed record hides its entity, so it cannot be asked for by that.
     * The log's own records of keys, signatures and commitments are always taken: an erasure reaches every
     * device, whatever it asks for.
     */
    readonly interest?: Omit<Interest, 'entities'>;
    /**
     * The platform's own Ed25519 check, which can be ten times as fast. It must follow RFC 8032 or be stricter, as OpenSSL is.
     * Only its yes is taken: what it refuses is judged here as without it, so every device still holds the same records.
     */
    readonly nativeCheck?: NativeCheck;
    /** Which fields of a concept's body get a packed column once opened. */
    readonly shapes?: Shapes;
    /** How many bytes to keep in memory of opened tiles, and as many of sealed ones. 64 MB when absent. */
    readonly memory?: number;
    /**
     * A store on this device alone, apart from the log's, for tiles already opened. Without it each start
     * opens every record again, and a search reads every tile. What is in it is encrypted, and its keys are in the
     * vault, so a redaction or a move closes it too. It takes about as much disk as the log. It can be
     * deleted at any time. One program at a time may use it.
     */
    readonly copies?: Engine;
    /**
     * Whether a key may act for an owner: a group, or a person's other key. Every device must answer alike, and once it
     * says yes it must not take that back. Without it an owner acts for itself.
     */
    readonly member?: (who: string, owner: string) => boolean;
    /**
     * Who may report a stolen key. A record by a key that was reported then waits until a report says that it counts, and one that
     * a report refuses is closed. A move of a key that is refused no longer counts, so what a thief redacted opens again once its key
     * is given back, from a backup say (`accept`). Every device of the log needs the same.
     */
    readonly stolen?: StolenKeys;
}
/** Whether a tile came from a sealed log; `null` when it holds only what every log keeps open. */
export declare function isSealed(tile: Tile): boolean | null;
/** A sealed log with its versions as they were written (`SealedLog.written`). */
export type Written = Pick<SealedLog, 'scan' | 'partsOf' | 'parts' | 'lostOf' | 'onLost' | 'asOf' | 'numberAt' | 'cameAt' | 'touchedSince' | 'point'> & {
    readonly store: Pick<Required<Store>, 'mark' | 'addedSince'>;
    readonly wholes: Wholes;
};
/** What a check of the whole log found (`SealedLog.verify`). */
export interface Verified {
    /** The point the log had reached. What came later was not looked at. */
    readonly point: string | null;
    /** How many were checked. One that lies in two tiles counts twice. */
    readonly records: number;
    /** Those that are not what their author signed, and why. */
    readonly refused: readonly {
        readonly id: string;
        readonly why: string;
    }[];
}
/**
 * What is known here of one record (`SealedLog.explain`). The `state` is a code that stays as it is, and `says` tells the
 * same in English. Only `unknown` and `invalid` can be somebody's mistake: what is awaited may still come.
 */
export type Explained = {
    readonly id: string;
    readonly says: string;
    /** For a version that holds only what changed and is closed: the version it was made of, which is why. */
    readonly base?: string;
} & ({
    readonly state: 'open';
}
/** Its key has not come. */
 | {
    readonly state: 'sealed';
    readonly author: string;
}
/** Its key belongs to others now, and has not been given to this device. */
 | {
    readonly state: 'moved';
    readonly to: readonly string[];
}
/** Its key was destroyed. Nobody can read it again. */
 | {
    readonly state: 'redacted';
    readonly by: readonly {
        readonly author: string;
        readonly stamp: number;
    }[];
}
/** It was opened, and does not hold what its concept does. A later version of the app may know better. */
 | {
    readonly state: 'invalid';
    readonly why: string;
}
/** A commitment whose author's signature has not come, so it does not count. */
 | {
    readonly state: 'unsigned';
    readonly author: string;
}
/** Records held here point at it, and it has not come. */
 | {
    readonly state: 'awaited';
    readonly namedBy: readonly string[];
}
/** The door did not allow it yet when it came. */
 | {
    readonly state: 'waiting';
}
/** It was turned away since the log was opened. */
 | {
    readonly state: 'refused';
    readonly why: string;
} | {
    readonly state: 'unknown';
});
/**
 * A log whose records are each encrypted under a key of their own and signed, so that one can be redacted and
 * the log still holds together. `PenLog.open` makes one when it is given a vault.
 */
export declare class SealedLog implements Readable {
    readonly sealed: true;
    private readonly log;
    private readonly vault;
    private readonly shapes;
    /** What the door says of a record whose form is right. */
    private readonly mayWrite;
    private readonly member;
    private readonly signer;
    private readonly nativeCheck;
    private readonly content;
    private readonly plain;
    /** Ids signed here a moment ago, whose signatures need no second look. */
    private readonly mine;
    /** The commitments that their authors signed, each as `<author> <id>`. */
    private readonly signed;
    /** The records known to be redacted here, each with the moves that did it. */
    private readonly redacted;
    /** The records whose key has moved, each with the steps that its owners hold it under now. */
    private readonly moved;
    /** How many moves of each record's key count, to nobody too, and of all together. */
    private readonly counted;
    private moves;
    /** Every record that a held move names, itself held or not. Only these can have another owner than their author. */
    private readonly named;
    /** Those with a move that `member` may still come to count, which are looked at each time. */
    private readonly undecided;
    /** The number of the last write that all of this was worked out from. */
    private at;
    /** The point of the state that the vault has a note of, the write that its notes reach, and whether anything was learned since. */
    private noted;
    private readonly opened;
    /** Notes of tiles that have no copy, as they are until something is closed or a key comes. */
    private readonly loose;
    private readonly memory;
    private readonly copies;
    /** Records closed since the copies were last gone through. While there are any, no copy is read. */
    private readonly doubt;
    private readonly copying;
    private readonly wholes;
    /** Versions that one held here was made of, and that were not held when it was looked for. */
    private readonly awaited;
    /** Tiles for `warm` to open, and those it opened, some of which cannot be copied as they are now. */
    private cold;
    private readonly tried;
    private readonly stolen;
    /** The records held here that a report refuses, moves too. */
    private readonly refused;
    /** Counts the times that what can be read has changed. */
    private epoch;
    private small;
    private readonly listeners;
    private readonly watchers;
    /** Records that the door did not take, and why. */
    private readonly turned;
    private last;
    /**
     * Lists of records that a write said keys were on their way for, and no later write that they came. Whoever wrote it is
     * putting them away now, or was stopped.
     */
    private coming;
    /** Those of this program, which it names again once it has looked what was written meanwhile. */
    private readonly putting;
    /** The writes that named keys and are its own, and whether each said that one was coming or came. */
    private readonly told;
    /** Keys that the vault holds already, for records to come. They are not known again after a restart. */
    private readonly spares;
    /** How many keys were used since the log was opened. No more than that are made ahead. */
    private used;
    /** Keys of records written at the same time, kept in one write. */
    private readonly keep;
    private constructor();
    /** Opens the log, and finishes any redaction that was cut short. */
    static open(options: SealedLogOptions): Promise<SealedLog>;
    /**
     * Reads, seals, signs and adds records, all or none, and gives their ids. One of a concept in `plain` is signed and not
     * sealed. The same draft given twice is two records, since each has a key of its own, and one record when it is not
     * sealed. A ref's role and target stay readable, so a target is an
     * id and never a name.
     */
    append(drafts: readonly Draft[]): Promise<string[]>;
    /** These drafts as records to write, with their keys in the vault. */
    private sealedOf;
    /** Keys that the vault holds. When the ones made ahead run out it is given more, in one write. */
    private newKeys;
    /**
     * The keys held under these names, each given by the step it belongs to. `records` are those whose own key may be
     * among them, with the hash of it.
     */
    private heldKeys;
    /** These records with the hash of their keys. */
    private keysOf;
    /** What is sealed, once `content` has read it here as every other device will. */
    private admitted;
    private read;
    private writer;
    private sign;
    private write;
    /**
     * This log as PrismQL's store. PrismQL takes the log itself and finds it. A record is added sealed, through `signs`, and
     * its door reads it as any other. Commitments are stored open and signed beside, and shown once their signature is held,
     * so `append` takes them and nothing else.
     */
    get store(): Store;
    private changesOf;
    /**
     * Moves the keys of these records to another owner, or with `null` to nobody, which redacts them.
     * The author owns a record's key at first, and an owner is a public key
     * or the name of a group that `member` knows. From here on the record is closed to whoever is not the
     * new owner, on this device and on each that pulls the move. `handover` gives the keys to send to
     * the new owner, and `handed` destroys them here once the new owner has them.
     *
     * What was made from these records and says so in a `made-from` ref goes with them, where this signer
     * owns it. What someone else owns is named in `left`, and is theirs to move or redact. So is what was written open, which
     * has no key: it stays readable, and to ask for one by its id is an error.
     */
    move(ids: readonly string[], by: {
        readonly stamp: number;
        readonly to: string | null;
    }): Promise<Moved>;
    /** Whether what is known now closes a record that could be read. */
    private goes;
    private isMine;
    private isGone;
    /**
     * Whether this key may say what a version read as: it acts for who wrote it or for who owns its key, and so may have that version
     * redacted too.
     */
    private speaksFor;
    /**
     * What the versions read as that hold only what changed since one of these, written whole, with the moves that give those records
     * to the versions' owners. Those after them lean on them in turn, and so stay readable too. With `own` only of versions that this
     * key wrote: whoever redacts may not have heard of them, and nobody else has to say it.
     */
    private wholeBefore;
    /** The records here that say what one of these versions read as, by someone who may say it. */
    private copiesHeld;
    /** What these versions read as, where a record that can be opened here says so. Of several the one with the first id. */
    private copiesOf;
    /** What was made from these records, and what was made from that in turn. */
    private madeFrom;
    /** Moves the keys to the null group. What was sealed under them cannot be opened again. */
    redact(ids: readonly string[], by: {
        readonly stamp: number;
    }): Promise<Moved>;
    /**
     * What became of records that were asked to be erased: those whose key was destroyed, and what `remains`. That is any of them
     * that can still be opened here or is not held, and what was made from one and was not erased with it. `receiptOf` makes a receipt of it.
     */
    erasure(ids: readonly string[]): Promise<{
        readonly erased: string[];
        readonly remains: string[];
    }>;
    /** Packs small tiles into large ones, as `Log.cut` does. */
    cut(concept: string): Promise<void>;
    /** Sends the remote the tiles it may lack, with everything in them sealed. No key is sent. */
    push(remote: Remote): Promise<{
        readonly sent: number;
    }>;
    /** This log as a source for another device, as `Log.served` gives it, with everything in it sealed. */
    served(): TileSource & Required<Pick<TileSource, 'since'>>;
    /**
     * Takes the tiles not seen before, the newest first, and destroys the key of every record they redact. What has come can
     * be read while the rest is on its way, and nothing waits for the source but this.
     */
    pull(remote: TileSource, place?: Place, options?: PullOptions): Promise<Pulled>;
    /** `between` is waited for after each share, once what came in it can be read. */
    private pullInShares;
    /**
     * Brings this log and a mailbox level: takes in the records and keys that the person's other devices left, takes the
     * keys of redacted records out of it, and leaves there what this device has. Safe to repeat, and to stop
     * halfway. **Only for devices that may read all of this log,** since every key that is held goes with its record.
     *
     * Keep the `reached` that it gives and hand it to the next call, which then asks for and sends only what is new. `progress`
     * is told after each share that came in. The newest come first, and their keys with them, so that a new device
     * can show them while the rest is on its way.
     */
    sync(mailbox: Mailbox, reached?: Reached, options?: PullOptions): Promise<Synced>;
    /**
     * Puts a copy of this log with its keys in `backup`, and takes away the copies there that are older than it keeps. `at` is the
     * time now, in milliseconds. Only what is new is written. Safe to repeat, and to stop halfway.
     *
     * Something that was erased can be got back from older copies for as long as `backup.days` after the next call, so call it
     * each day, or at least when something was erased.
     */
    backUp(backup: Backup, at: number): Promise<BackedUp>;
    /**
     * Takes in the records and keys of a backup, the newest when no time is given. What this log holds already stays. A key that was
     * destroyed here is not taken, unless a report of a stolen key refused the erasure. The key that signs is in no
     * backup, and neither are files that are kept beside the log.
     */
    restore(backup: Backup, at?: number): Promise<Restored>;
    private side;
    /**
     * The keys held of these records, to hand to a reader over a channel that keeps them secret. Each is
     * named by the step it is held under: the record's id, or that of the move that gave it.
     */
    keys(ids: readonly string[]): Promise<Map<string, Uint8Array>>;
    /**
     * The keys of these records that were moved here to another owner and wait to be sent to them. They
     * no longer open anything in this log.
     */
    handover(ids: readonly string[]): Promise<Map<string, Uint8Array>>;
    /**
     * Destroys the keys that waited for these records' new owner. Call it once the owner says that they
     * have them: nobody else can give the key back. A later move of the key does the same.
     */
    handed(ids: readonly string[]): Promise<void>;
    /**
     * The records held here that this key signed, in two parts: those that count, and those by a stolen key that no report names
     * yet. Before a key is reported all of its records are in the first. A report names those that count, so give it these.
     */
    signedBy(key: string): Promise<{
        readonly counts: readonly string[];
        readonly unsettled: readonly string[];
    }>;
    /** The names a record's key may be held under now. */
    private placesOf;
    /**
     * Takes keys from another holder. One is left out, and named, when its record or the move that gave
     * it is not held here yet, when the key has moved on or was destroyed since, or when the key is not
     * the one the record was sealed under.
     */
    accept(keys: ReadonlyMap<string, Uint8Array>): Promise<{
        readonly taken: number;
        readonly refused: readonly string[];
    }>;
    /** Those of these keys that open what they are named after, to `putAway`, and the names of the others. */
    private fitting;
    /**
     * Puts these keys in the vault in one write, and names them. One whose record was redacted or moved on since it was
     * found to fit is left out: it was destroyed here, and must not come back.
     */
    private putAway;
    /**
     * Puts keys in the vault for these records, and says so in the log before. Another program may redact one of them in between, so
     * `upToNow` has to follow: it destroys that key again, and then says that the others came. Cut short, the next opening does it.
     */
    private keepFor;
    /** Before a read: takes in what another program wrote since, so that what it closed is closed here too, and what it opened open. */
    private look;
    /** `catchUp` until nobody else wrote meanwhile, which what was put in the vault until then has to wait for. */
    private upToNow;
    /**
     * Does what programs left that were stopped while they put keys away: destroys again those of records that were closed meanwhile,
     * and says twice that the others came, since a program may still be at it. After two openings it is not looked at again.
     */
    private finishComing;
    /** Takes in a write that says that keys are coming for these records, or that they came. */
    private expect;
    /**
     * Destroys every key that the log says was redacted or has moved on. Opening, moving and pulling do
     * it already, each for what is new. This goes through everything again: call it after one of them threw, or
     * when `member` has learned who acts for whom.
     */
    settle(): Promise<void>;
    /**
     * Opens one tile that has no copy in `copies` yet, and says whether there may be more, so that the first read after the next
     * start waits for none of them. Call it in the background until it says no: after installing, restoring or
     * pulling, and whenever the app is idle. Saves and reads go between two calls. What it did is kept, so it may be stopped at
     * any time. Without `copies` there is nowhere to keep it, and it says no at once.
     */
    warm(): Promise<boolean>;
    /** The tiles that are worth a copy, have none and were not tried since a record was closed or a key came. */
    private without;
    /**
     * Checks every record held here once more: that its id is the hash of its content, and that its author signed
     * it. A record is checked when it comes in and a tile is checked against its name when it is read, so reading
     * does not do this. It finds what somebody changed in the store itself.
     */
    verify(): Promise<Verified>;
    /** Every tile in the ranges, but for those that a copy kept in `copies` says cannot match. */
    parts(concepts?: readonly string[], ranges?: Ranges, clues?: readonly Clue[]): Promise<Part[]>;
    /** The tiles that may hold these entities, by the copies kept. `null` without `copies`. */
    partsAbout(concept: string, entities: readonly string[]): Promise<Part[] | null>;
    /**
     * The tiles not yet `seen`, as they are stored: ids, concepts, authors, stamps and links can be read,
     * and the rest is closed. The log's own records of keys, signatures and commitments are left out.
     */
    unread(seen: ReadonlySet<string>, concepts?: readonly string[]): AsyncGenerator<Part>;
    partsOf(ids: readonly string[]): Promise<Part[]>;
    /** The point this log has reached, as `Log.point` gives it. */
    point(): Promise<string | null>;
    /** Names the point this log has reached, as `Log.snapshot` does. */
    snapshot(name: string): Promise<string | null>;
    snapshots(): Promise<Map<string, string | null>>;
    /**
     * The records held here by a point, opened with the keys held now. So what was redacted or moved since
     * is closed in every snapshot too, and a key that came later opens what had already come.
     */
    asOf(point: string | null): Promise<Readable & Pick<Past, 'ids' | 'unread'>>;
    private pastOf;
    /** @internal As `Log.numberAt`. */
    numberAt(point: string | null): Promise<number>;
    /** @internal As `Log.cameAt`. */
    cameAt(ids: readonly string[]): Promise<Map<string, number>>;
    /**
     * The ids of the records that the writes after a number brought or say something of: a move and a signature stand for the
     * record they are about. With each comes what was made from it, which opens and closes as it does.
     * @internal
     */
    touchedSince(n: number): Promise<string[]>;
    private touchedAlone;
    /**
     * The records that match, opened. One that cannot be opened has no entity to match, and stands with
     * an empty one and a body that says why: `{ '@sealed': true }`, or `{ '@moved': [...] }` or
     * `{ '@redacted': [...] }` with the moves that closed it, or `{ '@invalid': why }` when it opened and is not what its
     * concept holds.
     */
    scan(s: LogScan): Promise<Rec[]>;
    /**
     * This log with each version as it was written, so that one which holds only what changed is shown as that.
     * @internal
     */
    get written(): Written;
    /** Reads the sealed log, or its past, with what it holds opened. `written` leaves versions as they were written. */
    private over;
    private scanIn;
    /**
     * The records of a concept that were redacted, and those whose key moved away from here. A version that holds only what
     * changed is among them when what it was made of is.
     */
    lostOf(concept: string): Promise<Lost>;
    private lostIn;
    /** The versions that hold only what changed since one of these, or since another such version. None of `ids` is among them. */
    private leaning;
    /** These records as they were written, for those that are held. */
    private asWritten;
    onLost(forget: () => void): void;
    /**
     * Calls `changed` after each save, pull, move or key that came through this log, and gives a function that stops it.
     * What another program writes to the same store is seen, and told, at the next of these or the next read.
     */
    onChange(changed: () => void): () => void;
    private tell;
    /** @internal Counts the times that records held before could be read, or could not, otherwise than until then. */
    get era(): number;
    /** What became of a record, or why it cannot be read here. */
    explain(id: string): Promise<Explained>;
    private absent;
    private openAll;
    private partOf;
    /** Opens these tiles: from memory, or a copy, or the log. One that cannot hold what is sought may be left out. */
    private openFound;
    /** As a log's own, of what the tiles hold opened. Notes are kept with the copy of a tile, so without `copies` there are none. */
    notes(concept: string, kind: NoteKind, ranges?: Ranges): Promise<Notes | null>;
    /** What the copies give of these tiles, with `null` for one that cannot hold what is sought. */
    private fromCopies;
    private shapeOf;
    /** What is closed in a tile with these records, and in what it leans on. A copy made in one state is not read in another. */
    private stateOf;
    /** Keeps a copy of a tile that was opened whole, but for what is redacted. */
    private keepCopy;
    /** The copies that hold something closed since they were made. */
    private staleCopies;
    private openTile;
    /** An opened tile with its versions whole. One that cannot be made whole is closed as what it was made of is. */
    private madeWhole;
    private openWritten;
    /** The owners of these records' keys. */
    private custodyOf;
    /** The owners of the keys of the records named, by all the moves that name them. */
    private custody;
    /** Works out who may read what from the whole log, and destroys the keys that nobody may use here any more. */
    private finish;
    /** Goes on from the last note, or does `finish` when there is none that fits this log. */
    private goOn;
    /** The noted state, and the write up to which it holds. */
    private lastNote;
    /**
     * Notes the state in the vault once it is this many writes ahead of the last note. All keys that it closes are destroyed by
     * then. One that fails is made later: without it the next opening takes longer.
     */
    private note;
    /**
     * Does for what was written since what `finish` does for everything, so that it costs as much as what is new.
     * When it throws, the next call does the same again. Both ways end alike, in any order and however it was split.
     */
    private catchUp;
    /** Takes in reports of stolen keys, and gives the records whose keys may have another owner by them. */
    private reports;
    /** Looks whether a report refuses these, and closes or opens them. Of a move it gives the record. */
    private judgeAgain;
    /** Takes in who owns these records' keys, and brings the vault and the copies to it. */
    private learn;
    private count;
    /**
     * Keeps what a move leaves here before the old name of the key is destroyed. An owner who held it
     * already goes on holding it, and whoever moved it away keeps it aside for the new owner.
     */
    private carry;
    /** What was opened under the old state is dropped here and by whoever keeps answers made of it. */
    private changed;
    private inTurn;
}
