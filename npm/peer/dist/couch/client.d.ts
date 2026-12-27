/**
 * The mailbox's client: CouchDB reached with `fetch`, and nothing else.
 *
 * ADR-15 §1 is explicit that **PouchDB does not enter the patient app** — Hermes cannot compile
 * its design-document functions, and ADR-01 §7 does not admit a dependency of that size for a
 * feature that is four HTTP calls. Those four calls are here.
 *
 * What this module deliberately is not: a replicator. CouchDB's replication protocol exists to
 * make two databases agree, and the mailbox is not a database the device wants a copy of — it
 * is a queue the device drains and empties. The cursor that would make replication necessary
 * does not exist (ADR-14 §Outcome, finding 3): the receiver's position is `max(id)` in its own
 * `entries`, so `_local/` here holds one `update_seq` as a *hint*, and losing it costs one
 * wasted scan rather than a lost frame.
 *
 * Every response is treated as untrusted input. A mailbox is a server the operator runs, which makes it
 * exactly as trustworthy as ADR-15 says it is — trusted for availability, never for content —
 * and a client that believed a document because the server sent it would be the place that
 * assumption broke.
 */
export interface CouchResponse<T> {
    readonly status: number;
    readonly ok: boolean;
    readonly body: T;
}
/**
 * How a request proves who it is.
 *
 * ADR-15 §2: a challenge signed by the caller's Ed25519 key, exchanged for a short-lived ES256
 * JWT scoped to one database and one role. The token is fetched through this callback rather
 * than held, so a session that outlives a token refreshes without the caller noticing, and so
 * that nothing here ever sees the identity secret.
 */
export type TokenSource = () => Promise<string>;
/** What a `CouchClient` needs: one database, and how to authenticate to it. */
export interface CouchClientOptions {
    /** The database's URL, without a trailing slash: `https://host/mbx-<hex>`. */
    readonly database: string;
    /** Called for a bearer token before every request. */
    readonly token: TokenSource;
    /** Injected so tests need no server and the app needs no polyfill. */
    readonly fetch?: typeof globalThis.fetch;
    /** Bounds every request. A phone on a Nepali carrier is not a fast server. */
    readonly timeoutMs?: number;
}
export interface ChangeRow {
    readonly id: string;
    readonly seq: string;
    readonly deleted: boolean;
    readonly rev: string;
    readonly doc: Record<string, unknown> | null;
}
export interface Changes {
    readonly results: readonly ChangeRow[];
    readonly lastSeq: string;
}
/** A mailbox request that the server refused, or answered with something this client cannot use. */
export declare class CouchError extends Error {
    /** The HTTP status the mailbox answered with. */
    readonly status: number;
    /** `message` says which request failed and how. */
    constructor(status: number, message: string);
}
/**
 * One mailbox database over `fetch`: deposit, the change feed, purge, attachments and the
 * checkpoint. Every request fetches a fresh bearer token and has its own timeout, which aborts it.
 */
export declare class CouchClient {
    #private;
    /** Trailing slashes are stripped from the database URL; the timeout defaults to 30 seconds. */
    constructor(options: CouchClientOptions);
    /** Deposits frames. One document per frame, which is what the wire format already is. */
    bulkDocs(docs: readonly Record<string, unknown>[]): Promise<readonly {
        id: string;
        rev?: string;
        error?: string;
    }[]>;
    /**
     * Reads the change feed.
     *
     * `longpoll` is what lets a phone wait for a frame without polling a carrier's data plan to
     * death, and `includeDocs` is what makes collection one request instead of two — measured at
     * 326 ms end to end in ADR-15 §Spike verification.
     */
    changes(options?: {
        readonly since?: string;
        readonly longpoll?: boolean;
        readonly timeoutMs?: number;
        readonly includeDocs?: boolean;
        readonly limit?: number;
    }): Promise<Changes>;
    /**
     * Removes frames outright.
     *
     * **Not `DELETE`.** ADR-15 §Spike verification found that a deleted CouchDB document is still
     * readable by its previous revision, byte-identical, until compaction — so a mailbox that
     * promised "deleted on collection" and issued a `DELETE` would be keeping the ciphertext and
     * saying it was not. `_purge` is what makes the promise true, and the integration test reads
     * the old revision back and requires a 404.
     */
    purge(revisions: Readonly<Record<string, readonly string[]>>): Promise<void>;
    /**
     * The checkpoint, which is a hint and never a source of truth.
     *
     * `_local/` documents do not replicate and do not appear in the change feed, which is exactly
     * right for something the device keeps for its own convenience. If it is lost, the next drain
     * starts from `0` and the ULID merge makes every re-delivered frame a no-op.
     */
    readCheckpoint(name: string): Promise<{
        seq: string;
        rev?: string;
    }>;
    /**
     * Writes `seq` as the checkpoint `name`, with `rev` to replace the one already there. A write the
     * mailbox refuses is ignored; a request that fails outright still rejects.
     */
    writeCheckpoint(name: string, seq: string, rev?: string): Promise<void>;
}
