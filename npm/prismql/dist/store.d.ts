/**
 * What a backend is: two verbs. `append` adds records and `scan` reads them back; there is no verb
 * that changes or removes one, so a backend cannot leave the monotone side by itself. Every
 * decision (what a read means, what waits for a commitment, who may ask) is made above it.
 *
 * `storeLaws` in `@cosys/prismql/testing` states what a backend owes, and any backend runs it.
 *
 * @module
 */
import { type Rec } from '@cosys/meta';
/** Which records to read: every key given must hold. An empty list matches nothing. */
export interface Scan {
    readonly concepts?: readonly string[];
    readonly entities?: readonly string[];
    readonly ids?: readonly string[];
    /** Records with a ref to one of these. */
    readonly targets?: readonly string[];
}
/** Where records are kept. Records are only ever added. */
export interface Store {
    /**
     * Adds records. A record already held is a no-op, so a retry is safe. A different record under a
     * held id is refused with a `PenError`, and the held one stays.
     */
    append(records: readonly Rec[]): Promise<void>;
    /** The records that match, in any order. A record is seen by every scan after its append. */
    scan(scan: Scan): Promise<Rec[]>;
    /**
     * Says whether anything changed: while it gives the same text, every scan gives the same records, whoever writes to the store.
     * It is asked before each read, so it costs far less than a scan. An engine then keeps what it loaded from one read to the
     * next, and loads all of it each time without this.
     */
    readonly mark?: () => Promise<string>;
    /**
     * The records added since a mark, or `null` when that cannot be told or something else changed too. It may name some that were
     * held before.
     */
    readonly addedSince?: (mark: string) => Promise<readonly Rec[] | null>;
    /** Calls `forget` when content was taken away, as by a redaction. What was made from it is dropped then, before any read. */
    readonly onLost?: (forget: () => void) => void;
    /**
     * Calls `changed` after each change that came through this store, and gives a function that stops it. Without it, an engine
     * knows of its own writes alone.
     */
    readonly onChange?: (changed: () => void) => () => void;
    /**
     * Set by a store that signs and names its records itself, as a sealed PenLog does. PrismQL then hands it what a record
     * says, and `append` takes commitments alone.
     */
    readonly signs?: SigningStore;
    /** Set by a store that ends a record only at a request, as every PenLog does. A schema then names the request's concept. */
    readonly endsAtRequest?: true;
}
/** The part of a store that signs and names what it is given. */
export interface SigningStore {
    /** The one key that writes here, or `null` where nothing can be written. */
    readonly author: string | null;
    /** Adds records, all or none, and gives them back in the same order with the ids and the author they now have. */
    add(records: readonly Omit<Rec, 'id' | 'author'>[]): Promise<Rec[]>;
}
/** What PrismQL can be given to keep its records in: a store, or anything that has one, as every open PenLog does. */
export type HasStore = Store | {
    readonly store: Store;
};
/** The store itself, of whichever of the two was given. */
export declare const storeOf: (x: HasStore) => Store;
/** The scan as a test on one record: what every backend's answer is compared with. */
export declare const inScan: (s: Scan, r: Rec) => boolean;
/** A store in memory: a pen log and nothing else. */
export declare function memoryStore(): Store;
