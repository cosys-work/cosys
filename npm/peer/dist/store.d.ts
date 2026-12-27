import type { AttachmentBody, Cursor, SyncEntry } from './messages.js';
/**
 * Everything the session needs from the database, and nothing it needs from Drizzle.
 *
 * AGENTS.md rule 5 keeps data access behind `src/data/repo`, and ADR-14 §2 puts this package
 * in the monorepo for two apps to share. Both point the same way: the session talks to this
 * interface, the pilot app implements it over the repositories, the clinic process implements
 * it over whatever it keeps, and the spike implements it in a Map.
 *
 * ## The cursor that does not exist
 *
 * The obvious design gives sync a cursor table: what we have received from each peer, updated
 * as batches land, consulted on resume. Writing it out made it disappear. Rows are streamed in
 * ULID order within one device's log, and ADR-02's merge inserts by ULID and never updates —
 * so `max(id) where device_id = ?` **is** the cursor, exactly, at all times, with no second
 * source of truth to fall out of step and nothing to rebuild after a crash. A session that
 * dies halfway through a batch resumes from the last row that actually landed, because that
 * is the only thing the number could mean.
 *
 * ADR-02 §Backup said a future sync layer would use the same merge semantic. It turns out to
 * get the resume for free as well.
 *
 * The exception is attachments, which are bytes rather than rows: a half-arrived file has no
 * ULID to be the high-water mark of, so `putAttachment` verifies the digest before it commits
 * and a partial one is simply re-fetched next session.
 */
/** What `PeerStore.applyRows` did with one batch. */
export interface RowApplyResult {
    /** Rows that were new and are now stored. */
    readonly inserted: number;
    /** Already present under the same id — the idempotent half of the merge. */
    readonly skipped: number;
    /** The ids that were new. A row that means something is acted on once, on the delivery that landed it. */
    readonly newIds: readonly string[];
}
/** The storage a sync session reads from and writes to; each app implements it over its own database. */
export interface PeerStore {
    /** Every device log this store holds, and how far it holds it. The resume state. */
    cursors(): Promise<readonly Cursor[]>;
    /** Rows from one device's log above `after`, in ULID order. */
    rowsSince(deviceId: string, after: string | null, limit: number): Promise<readonly SyncEntry[]>;
    /** Insert-if-new by ULID. Never updates: `entries` is append-only (AGENTS.md rule 3). */
    applyRows(rows: readonly SyncEntry[]): Promise<RowApplyResult>;
    /** Attachment metadata for rows being sent, so the receiver knows what bytes follow. */
    attachmentsFor(entryIds: readonly string[]): Promise<readonly AttachmentBody[]>;
    /** Whether the attachment with this lowercase SHA-256 hex digest is held. */
    hasAttachment(sha256Hex: string): Promise<boolean>;
    /** The bytes of the attachment with this lowercase SHA-256 hex digest, in chunks. */
    readAttachment(sha256Hex: string): AsyncIterable<Uint8Array>;
    /**
     * Commits only if the bytes hash to the name they arrived under.
     *
     * **An id already held is a success that touches nothing** (2026-10-16, the review of PR
     * #121). Re-delivery is part of the protocol, not an accident: `haveAttachments` is bounded,
     * and a sender re-sends what it cannot see listed. The app's store used to rewrite the file
     * under the existing name, fail the insert on the duplicate id, and then delete that file in its
     * cleanup, which destroyed the copy it already held.
     *
     * **The bytes arrive as a stream** (2026-10-30, ADR-03 rule 7, PLAN M26-3): the session hands
     * chunks over as they come off the wire and waits for each to be taken. A store hashes as it
     * writes and keeps nothing when the digest does not match or the stream fails part way; it may
     * answer without reading the stream at all (an id it already holds). `chunksOf` turns bytes
     * already in memory into one.
     */
    putAttachment(meta: AttachmentBody, chunks: AsyncIterable<Uint8Array>): Promise<boolean>;
    /**
     * Destroys rows this device did not author, at their author's request (ADR-16 §1).
     *
     * The only destructive operation in the package, and deliberately the only one: ADR-02 makes
     * `purge` the single way data leaves, and a revocation is that operation aimed at one peer's
     * rows. It is not a tombstone — a tombstone would leave the reading on the disk and hide it
     * in the UI, which is not what a patient who asked for removal has asked for — and it takes
     * the attachments those rows referenced with them, because a lab report is the row's contents
     * rather than a separate thing the revocation forgot about.
     */
    removeRows(predicate: (row: SyncEntry) => boolean): Promise<{
        rows: number;
        attachments: number;
        /**
         * Attachment bytes the store could not remove after their rows went (ADR-17 §6, added
         * 2026-09-23). A file that will not delete is the ordinary way a holder ends up doing part
         * of what it was asked, and an erasure receipt has to say so rather than count it as done.
         * Absent means none.
         */
        attachmentsLeft?: number;
    }>;
    /** How many rows match, for reporting what a revocation left behind. */
    countRows(predicate: (row: SyncEntry) => boolean): Promise<number>;
}
/** The spike's store: the same semantics, in Maps, so the session can be tested without a DB. */
export declare function createMemoryStore(rows?: readonly SyncEntry[]): PeerStore & {
    readonly rows: Map<string, SyncEntry>;
    readonly blobs: Map<string, Uint8Array>;
    readonly meta: Map<string, AttachmentBody>;
};
/** Bytes already in memory as the stream `PeerStore.putAttachment` takes, in 32 KiB chunks. */
export declare function chunksOf(bytes: Uint8Array, size?: number): AsyncIterable<Uint8Array>;
