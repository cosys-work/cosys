/**
 * The records of one kind, written and read with the types of its schema: what a screen needs, by the names people expect.
 *
 * @module
 */
import { type Archetype } from '@cosys/meta';
import type { Merged } from '../kernel/archetypes.js';
import type { DraftOf, Kind, RecOf } from '../kernel/kinds.js';
import type { Lost } from '../kernel/log.js';
import type { SealedLog } from '../kernel/sealed.js';
import { type Among, type Settled } from './answer.js';
/** The latest of an entity, and the point of the log that it was read at. */
export interface Latest<Out> extends Lost {
    /** A later record may change it. */
    readonly standing: 'as-held';
    readonly value: RecOf<Out> | null;
    /**
     * Others that nothing replaced either. They were written apart, on two devices for one, and nobody has chosen. `value`
     * is the one with the highest stamp, and of those the last by id, so every device shows the same.
     */
    readonly others: readonly RecOf<Out>[];
    readonly point: string | null;
}
/** What the records of an entity come to, by the archetype of their kind. */
export interface Value<Out, A> extends Lost {
    /** A later record may change it. */
    readonly standing: 'as-held';
    /**
     * `null` when nothing can be read here. What was redacted or moved is not in it, and is named beside it for the whole kind, since whom it
     * was about can no longer be read.
     */
    readonly value: Merged<Out, A> | null;
    /** Of a kind with versions: the others that nothing replaced, as `latest` gives them. */
    readonly others: readonly RecOf<Out>[];
    readonly point: string | null;
}
/** What changed since a point, by entity. */
export interface LatestSince<Out> {
    /** The point to ask with next. */
    readonly point: string | null;
    /** The entities whose latest may have changed, each with the latest it has now. */
    readonly entities: ReadonlyMap<string, Latest<Out>>;
    /**
     * Records that came or changed and cannot be read here, so neither can whom they are about. Whoever shows one of them asks
     * again for the entity it was about.
     */
    readonly closed: readonly string[];
}
/** What a watcher is told: add `shown`, take away `hidden`, and it has all that can be read. */
export interface Seen<Out> {
    readonly shown: readonly RecOf<Out>[];
    /** Records that can no longer be read here, by id. */
    readonly hidden: readonly string[];
    /** The point of the log that this brings the watcher to. */
    readonly point: string | null;
}
/** The records of one kind, written and read with its types. `records` makes it. */
export interface Records<In, Out, A extends Archetype | undefined = Archetype | undefined> {
    /** Saves one, and gives its id. Give several to `addAll`, which saves them together or not at all. */
    add(d: DraftOf<In>): Promise<string>;
    addAll(ds: readonly DraftOf<In>[]): Promise<string[]>;
    /**
     * Saves one in place of the latest of its entity, and of any written apart from it. The old ones stay in `history`. A kind whose archetype
     * has no versions has none to replace, and refuses.
     */
    replace(d: DraftOf<In>): Promise<string>;
    /** All that can be read here, by stamp and then by id. What is closed is named beside them. */
    all(f?: Among): Promise<Settled<RecOf<Out>[]>>;
    /**
     * The latest of an entity now, or as this device had it at a point that `point` or `snapshot` of the log gave. What was
     * redacted or moved since is closed in the past as well.
     *
     * `asOf` is a stamp, and gives what was in force then by all that is held now, whenever it came. So a correction that was
     * written in time and came late counts, where `at` does not know it yet. The two are not asked together.
     */
    latest(entity: string, o?: {
        readonly at?: string | null;
        readonly asOf?: undefined;
    } | {
        readonly asOf: number;
        readonly at?: undefined;
    }): Promise<Latest<Out>>;
    /**
     * What the records of an entity come to, by the archetype of the kind: a sum, a union, the latest version, or each part of a product by its own. A
     * kind that says none refuses.
     *
     * It knows nothing of time, so of an `ephemeral` kind it gives the last, which may have ended. The first time it reads every record of
     * the entity, and after that only what was written since. An archetype with `numerical` or `categorical` in it, which keep every record, reads
     * them all each time. What it keeps for this stays in memory, and is never written or sent.
     */
    value(entity: string): Promise<Value<Out, A>>;
    /**
     * The entities whose latest may have changed since a point, and all of them for `null`. It reads what was written since, so a
     * list of latest records is brought up after a restart without a look at any history.
     */
    latestSince(point: string | null): Promise<LatestSince<Out>>;
    /** Every version of an entity, oldest first. */
    history(entity: string): Promise<Settled<RecOf<Out>[]>>;
    /**
     * Tells `next` what can be read now, and then what each save, pull, redaction and key changes. It is told one thing at
     * a time, and nothing when nothing changed. When reading fails, `failed` is told, and the next change tries
     * again. Gives a function that stops it.
     */
    watch(next: (seen: Seen<Out>) => void, o?: {
        readonly entity?: string;
        readonly failed?: (e: unknown) => void;
    }): () => void;
}
/**
 * The records of a kind in a log that was opened with it (`kindsOf`). The door read each body with the kind's schema, so
 * none is checked again. A kind with `delete` is read through `@cosys/prismql`, which knows what was ended.
 */
export declare function records<In, Out, A extends Archetype | undefined = Archetype | undefined>(log: SealedLog, kind: Kind<In, Out, A>): Records<In, Out, A>;
