import { z } from 'zod';
/**
 * The row as it travels, and the two facts about a correction that never do, are the
 * substrate's entry shape (`@cosys/record/row`, 2026-10-22): a modality's projections are written
 * against it, and a modality cannot import this package to reach it.
 */
export { LOCAL_ONLY_FIELDS, syncEntrySchema, toWireRow, type LocalCorrectionFacts, type SyncEntry, } from './deps.js';
/** Where one device's log has got to, as far as the sender knows. */
export declare const cursorSchema: z.ZodObject<{
    deviceId: z.ZodString;
    lastUlid: z.ZodNullable<z.ZodString>;
}, z.core.$strip>;
/** One device log's cursor, as `cursorSchema` parses it. */
export type Cursor = z.infer<typeof cursorSchema>;
/**
 * Five, not six.
 *
 * The protocol had an `ack` — "I have applied this log through here" — until `store.ts`'s
 * cursor turned out not to exist: the receiver's `max(id)` per device log *is* what an ack
 * would have carried, it is already durable, and it is already correct after a crash. A
 * message whose only job is to restate a number both sides can compute is a message that can
 * disagree with it. Recorded in ADR-14 §Outcome.
 */
export declare const MESSAGE_TYPE: {
    /** "Here is what I already have, per device log." Sent first, by both sides. */
    readonly cursors: 1;
    /** A batch of entries from one device's log, in ULID order. */
    readonly batch: 2;
    /** The metadata for one attachment; its bytes follow in `chunk` messages. */
    readonly attachment: 3;
    /** Bytes of the attachment named by the preceding `attachment` message. */
    readonly chunk: 4;
    /** "I have nothing further to send." Not a close: the other direction may still run. */
    readonly done: 5;
    /**
     * Signed statements of the plugin catalogue: listings and revocations (ADR-21 §7, *Built from
     * 2026-10-25*). Opaque here; the app believes one only when it verifies. Sent only to a peer
     * whose cursors carried `catalogue`, so a peer on an older build never sees the type.
     */
    readonly statements: 6;
    /** A plugin module the peer asked for by digest; its bytes follow in `chunk` messages. */
    readonly module: 7;
    /**
     * A preview rendition of an image attachment, in a mailbox frame of its own (ADR-15 §5 as
     * amended 2026-10-30, PLAN M26-4); its bytes follow in `chunk` messages. Never sent in a live
     * session, which carries the file itself.
     */
    readonly rendition: 8;
};
export type MessageType = (typeof MESSAGE_TYPE)[keyof typeof MESSAGE_TYPE];
/** Modules one side may ask for in one session. */
export declare const MAX_WANTED_MODULES = 32;
export declare const cursorsBodySchema: z.ZodObject<{
    have: z.ZodArray<typeof cursorSchema>;
    wantAttachments: z.ZodBoolean;
    haveAttachments: z.ZodArray<z.ZodString>;
    catalogue: z.ZodOptional<z.ZodObject<{
        wantModules: z.ZodArray<z.ZodString>;
    }, z.core.$strip>>;
    payloadVersions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodInt>>;
    relayOffer: z.ZodOptional<z.ZodUnknown>;
}, z.core.$strip>;
/** Statements per `statements` message, at most. */
export declare const MAX_STATEMENTS = 64;
export declare const statementsBodySchema: z.ZodObject<{
    items: z.ZodArray<z.ZodUnknown>;
}, z.core.$strip>;
/** The largest module the host compiles (`@cosys/plugins`' `MODULE_MAX`), and so the most sent. */
export declare const MODULE_MAX_BYTES: number;
export declare const moduleBodySchema: z.ZodObject<{
    sha256: z.ZodString;
    byteSize: z.ZodInt;
}, z.core.$strip>;
/**
 * A batch, whose rows are deliberately *not* parsed here.
 *
 * `restore` counts a row it cannot validate and skips it, because "a row that does not parse is
 * counted and skipped rather than inserted" (AGENTS.md rule 7, `backup/rows.ts`). A schema that
 * validated the whole array would instead throw on the first bad row and take the other 199
 * with it — one malformed row from a peer running a newer build would end the session rather
 * than cost one reading. So the envelope is checked here and each row is checked on its own in
 * `session.ts`, which is where the counting lives.
 */
/** The most statements one batch carries beside its rows: one per lab bridge, and few are paired. */
export declare const MAX_BATCH_ENTRIES = 16;
/** The longest view name a batch may declare. Every name a grant can produce is well inside it. */
export declare const VIEW_NAME_MAX_LENGTH = 120;
export declare const batchBodySchema: z.ZodObject<{
    deviceId: z.ZodString;
    after: z.ZodNullable<z.ZodString>;
    rows: z.ZodArray<z.ZodUnknown>;
    view: z.ZodOptional<z.ZodString>;
    entries: z.ZodOptional<z.ZodArray<z.ZodUnknown>>;
    before: z.ZodOptional<z.ZodInt>;
}, z.core.$strip>;
export declare const attachmentBodySchema: z.ZodObject<{
    id: z.ZodString;
    entryId: z.ZodString;
    mime: z.ZodString;
    sha256: z.ZodString;
    byteSize: z.ZodInt;
    createdAt: z.ZodString;
}, z.core.$strip>;
/**
 * A rendition: the full attachment it stands in for, and its own size and digest. The receiver
 * keeps it only beside a row it holds and only until that file arrives (PLAN M26-4).
 */
export declare const renditionBodySchema: z.ZodObject<{
    of: typeof attachmentBodySchema;
    byteSize: z.ZodInt;
    sha256: z.ZodString;
}, z.core.$strip>;
export type CursorsBody = z.infer<typeof cursorsBodySchema>;
export type BatchBody = z.infer<typeof batchBodySchema>;
/** An `attachment` message's body, as `attachmentBodySchema` parses it. */
export type AttachmentBody = z.infer<typeof attachmentBodySchema>;
export type StatementsBody = z.infer<typeof statementsBodySchema>;
export type ModuleBody = z.infer<typeof moduleBodySchema>;
/** A `rendition` message's body. */
export type RenditionBody = z.infer<typeof renditionBodySchema>;
/** A decoded sync message: its `MESSAGE_TYPE` and its parsed body, or raw bytes for a `chunk`. */
export type Message = {
    readonly type: typeof MESSAGE_TYPE.cursors;
    readonly body: CursorsBody;
} | {
    readonly type: typeof MESSAGE_TYPE.batch;
    readonly body: BatchBody;
} | {
    readonly type: typeof MESSAGE_TYPE.attachment;
    readonly body: AttachmentBody;
} | {
    readonly type: typeof MESSAGE_TYPE.chunk;
    readonly bytes: Uint8Array;
} | {
    readonly type: typeof MESSAGE_TYPE.statements;
    readonly body: StatementsBody;
} | {
    readonly type: typeof MESSAGE_TYPE.module;
    readonly body: ModuleBody;
} | {
    readonly type: typeof MESSAGE_TYPE.rendition;
    readonly body: RenditionBody;
} | {
    readonly type: typeof MESSAGE_TYPE.done;
};
/**
 * The other side broke the sync protocol: a handshake or message that is malformed, unsigned or
 * out of place. The message says what was wrong.
 */
export declare class ProtocolError extends Error {
    /** A protocol error with `message` as its explanation. */
    constructor(message: string);
}
