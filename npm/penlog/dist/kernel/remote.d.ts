/**
 * Where devices leave tiles for each other: CouchDB or any store that speaks S3. A tile is stored
 * under a name that follows from its content, so writing it twice is writing it once, two devices never
 * write different bytes to one name, and no list of what is current has to be agreed.
 *
 * The caller passes `fetch`, which carries the address's sign-in. This package holds no key or host.
 *
 * @module
 */
import type { Takes } from './interest.js';
/** What came to a source after a point in it. */
export interface Tail {
    /** In the order they came to the source, if it keeps one. A pull starts with the last. */
    readonly names: readonly string[];
    /** The point to ask from next time, or `null` when nothing has come yet. */
    readonly upTo: string | null;
    /** Whether these are all of the source's tiles: it was not asked from a point, or does not know the one given. */
    readonly whole: boolean;
    /** What the source itself takes from others. Absent when it does not say, as a mailbox cannot. */
    readonly takes?: Takes;
}
/** What a log pulls from: a store that devices share, or another device's log (`Log.served`). */
export interface TileSource {
    /** The name a tile is kept under. */
    nameOf(tile: string): string;
    list(): Promise<string[]>;
    /** The bytes under a name, or `null`. What they claim to be is checked by the log that takes them. */
    get(name: string): Promise<Uint8Array | null>;
    /**
     * The names that came after a point, so that a pull costs what is new and not what is there. A source
     * that keeps no such order, as S3 does not, leaves this out and is listed whole. One that can read its
     * tiles names only those the interest takes. A mailbox cannot, and names them all.
     */
    since?(after: string | null, interest?: Takes): Promise<Tail>;
}
/**
 * A place where devices leave tiles for each other, to push to and pull from. It has no verb that removes a
 * tile.
 */
export interface Remote extends TileSource {
    /** Keeps a tile's bytes. One already kept is left as it is. */
    put(tile: string, bytes: Uint8Array): Promise<void>;
}
/**
 * The part of the platform's `fetch` that a remote uses. Pass one that signs in, since no remote here holds a
 * password.
 */
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
/** A remote in memory, for tests and for devices that run in one program. */
export declare function memoryRemote(): Remote;
/** A CouchDB database, by its URL. Each tile is a document with one attachment. */
export declare function couchRemote(options: {
    readonly fetch: Fetch;
    readonly url: string;
}): Remote;
/** A bucket on S3 or a store that speaks it. `url` is the bucket's, and `fetch` signs the request. */
export declare function s3Remote(options: {
    readonly fetch: Fetch;
    readonly url: string;
    readonly prefix?: string;
}): Remote;
/**
 * A remote whose keeper reads neither the tiles nor their content names: it sees how many there are,
 * how large each is and when it came. The nonce follows from the tile's name under a key of its own,
 * so a tile seals to the same bytes on every device and no nonce is used for two contents.
 */
export declare function encrypted(remote: Remote, key: Uint8Array): Remote;
