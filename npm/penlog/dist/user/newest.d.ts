/**
 * The latest versions of an entity, kept between reads. `heads` reads every version each time. This reads them the first
 * time an entity is asked for, and after that only what was written since, so it costs the same however long the history is.
 *
 * For the past it keeps each version's span too: the write that brought it, and the first that brought one in its place. Beside it
 * stands the span by stamp, which is when it was written and not when it came here.
 *
 * What an entity's records come to is kept too, where the archetype lets later records be merged into it. It is never written down
 * or sent: a device gives its records, and each works out the value.
 *
 * All of it goes when a key does.
 *
 * @module
 */
import type { Archetype, Rec } from '@cosys/meta';
import type { Store } from '@cosys/prismql';
import { type Lost } from '../kernel/log.js';
import type { SealedLog, Written } from '../kernel/sealed.js';
type From = Pick<Required<Store>, 'mark' | 'addedSince'>;
/** What `heads` gives, by stamp and then by id, without the name of all that it was read from. */
type Standing = {
    readonly value: readonly Rec[];
} & Lost;
/** A sealed log, or the same with its versions as they were written. */
type Reads = SealedLog | Written;
/** What changed since a point. */
export interface Since {
    /** The point to ask with next. */
    readonly point: string | null;
    /** The entities whose latest may have changed, each with the latest it has now. */
    readonly entities: ReadonlyMap<string, readonly Rec[]>;
    /** Records of the concept that came or changed and cannot be read here. */
    readonly closed: readonly string[];
    readonly lost: Lost;
}
/** The latest versions in one log. */
export declare class Newest {
    private readonly log;
    private readonly from;
    /** For each entity, the versions that nothing held here replaces and that end no other. Some may be ended themselves. */
    private readonly kept;
    /** For each entity whose past somebody asked for, all its versions that end no other. */
    private readonly spans;
    /** For each entity that `merged` was asked for, what its records come to. */
    private readonly values;
    private readonly lost;
    /** What these were brought up to. */
    private at;
    private last;
    constructor(log: Reads, from: From);
    private forget;
    private inTurn;
    /** The latest of an entity as of now. */
    of(concept: string, entity: string): Promise<Standing>;
    /**
     * What the records of an entity come to. The first time it reads them all, and after that only what was written since, where the archetype
     * allows it.
     */
    merged(concept: string, entity: string, archetype: Archetype): Promise<{
        readonly value: unknown;
        readonly point: string | null;
    } & Lost>;
    /** Merges what came into what is kept. What cannot be merged in is let go of, and read whole when it is asked for. */
    private mergeIn;
    /** The latest of an entity as it was at a point, of the records that can be read now. */
    asOf(concept: string, entity: string, point: string | null): Promise<Standing>;
    /** The latest of an entity as of a stamp, of the records that are held now. A late one may still change it. */
    stamped(concept: string, entity: string, stamp: number): Promise<Standing>;
    private spansFor;
    /** The entities of a concept whose latest may have changed since a point, or all of them for `null`. */
    since(concept: string, point: string | null): Promise<Since>;
    /** Reads again when something was written, or a key came or went, while this was read. */
    private atOneMark;
    private lostNow;
    /** The latest of each of these entities. */
    private latest;
    /** The ids of these records that end nothing, and that no record held here replaces. */
    private unreplaced;
    /** The spans of these records, but for those that end another. */
    private spansOf;
    /** Takes in what was written since the last read. */
    private bringUp;
    /** These records, less those that were ended by what this log holds, or its past. */
    private standing;
}
/** The one that a sealed log has, however many readers it has. */
export declare function newestOf(log: Reads): Newest;
export {};
