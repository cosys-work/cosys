/**
 * **The lens for `tombstone`: canonical JSON up to MACER, and MACER down as a view** (ADR-37 §12,
 * call N14; PLAN M56-8). Nothing already signed is rewritten. A tombstone signed over canonical
 * JSON keeps those bytes and that signature; a reader reads it through this pair, and a row written
 * as MACER's `tombstone` v2 is shown to a peer on version 1 through the downgrade.
 *
 * Version 1 is `tombstonePayloadSchema`: `targetId` (a ULID), `targetKind`, and an optional
 * `targetOccurredAt` (ISO 8601 with an offset). Version 2 is the spec's `Tombstone`
 * (`spec/Macer/Concepts/Tombstone.lean`) in the JSON projection `@cosys/macer` reads (the vectors'
 * `value`), with `v: 2`: the hidden row is a relation with the role `retracts` to its ULID, and its
 * time an `Instant` of UTC milliseconds and an offset in minutes, which keeps the original text
 * only when rendering those two would not give it back (`Z` for `+00:00`, a fraction finer than a
 * millisecond, an offset written without its colon).
 *
 * `downgrade ∘ upgrade` is the identity on every version 1 payload, by construction: the time
 * either renders back to its text or keeps it, and the ULID and the kind pass through.
 *
 * **Not registered.** `registerMigration(TOMBSTONE_V2)` would make every build say it reads
 * tombstones at version 2 when it opens a session (`payloadVersions`), and the health and clinic
 * rows a tombstone hides stay off the MACER wire until both pairing ceremonies have run (ADR-37
 * call 2). Registering it is the step that puts tombstones on that wire.
 *
 * @module
 */
import type { MigrationPair } from './versions.js';
/** An instant and its offset as ISO 8601: seconds always, milliseconds when there are any. */
export declare function renderInstant(utcMs: number, offsetMin: number): string;
/** The MACER `Instant` of an ISO 8601 time with an offset, in its JSON projection. */
export declare function instantOf(iso: string): {
    utcMs: string;
    offsetMin: string;
    text?: string;
};
/** The text a MACER `Instant` stands for: its kept text, or its rendering. */
export declare function textOfInstant(instant: {
    utcMs: string;
    offsetMin: string;
    text?: string;
}): string;
/** Tombstone version 1 to 2, and back. */
export declare const TOMBSTONE_V2: MigrationPair;
