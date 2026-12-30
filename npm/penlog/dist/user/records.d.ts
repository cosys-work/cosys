/**
 * The records of one kind, written and read with the types of its schema: what a screen needs, by the names people expect.
 *
 * @module
 */
import type { DraftOf, Kind, RecOf } from '../kernel/kinds.js';
import type { SealedLog } from '../kernel/sealed.js';
import { type Among, type AsHeld, type Settled } from './answer.js';
/** The latest of an entity, and the point of the log that it was read at. */
export interface Latest<Out> extends AsHeld<RecOf<Out> | null> {
    /**
     * Others that nothing replaced either. They were written apart, on two devices for one, and nobody has chosen. `value`
     * is the one with the highest stamp, and of those the last by id, so every device shows the same.
     */
    readonly others: readonly RecOf<Out>[];
    readonly point: string | null;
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
export interface Records<In, Out> {
    /** Saves one, and gives its id. Give several to `addAll`, which saves them together or not at all. */
    add(d: DraftOf<In>): Promise<string>;
    addAll(ds: readonly DraftOf<In>[]): Promise<string[]>;
    /** Saves one in place of the latest of its entity, and of any written apart from it. The old ones stay in `history`. */
    replace(d: DraftOf<In>): Promise<string>;
    /** All that can be read here, by stamp and then by id. What is closed is named beside them. */
    all(f?: Among): Promise<Settled<RecOf<Out>[]>>;
    latest(entity: string): Promise<Latest<Out>>;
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
export declare function records<In, Out>(log: SealedLog, kind: Kind<In, Out>): Records<In, Out>;
