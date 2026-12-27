/**
 * The bridge's outbox: signs `bridge:` row drafts under the bridge key and deposits them, sealed,
 * into one patient's mailbox.
 * @module
 */
import { type DeviceIdentity, type Mailbox, type MailboxAddress, type SyncEntry } from '@cosys/peer';
import type { BridgeRowDraft } from './codec.js';
import '@cosys/record/bridge-kinds';
/**
 * The network face of a bridge (ADR-22 §1): it signs each row under the bridge key and deposits
 * it into the one patient's mailbox, as any depositor does (ADR-15 §2). The mailbox is not told
 * what it carries; a bridge is one more depositor the patient allowed, and nothing in `wire.ts`,
 * the messages or the mailbox changes for it.
 */
export interface OutboxOptions {
    /** The bridge's identity: its seed is the bridge key its directory entry names. */
    readonly identity: DeviceIdentity;
    /** Which running copy this is, for the instance signature (`bridge-rows.ts`). */
    readonly instance: string;
    /** The patient's certified mailbox key, from the directory. */
    addressOf(patient: string): Promise<MailboxAddress>;
    /** The patient's mailbox, as a depositor sees it. */
    depositTo(patient: string): Mailbox;
    /** The clock for row ids and `recordedAt`; the system clock when absent. */
    readonly now?: () => Date;
}
/** Delivers signed bridge rows to one patient at a time; made by {@link createOutbox}. */
export interface Outbox {
    /** Signs the drafts for `patient`, deposits them in one frame, and returns the rows as sent. */
    deliver(patient: string, drafts: readonly BridgeRowDraft[]): Promise<readonly SyncEntry[]>;
    /**
     * Deposits rows another class already signed, in one frame: the request-to-pay bridge's
     * `pay:status` rows (ADR-28 §11), which carry the bridge key's signature of their own and take
     * the place of `bridge:ack` for payments.
     */
    deliverRows(patient: string, rows: readonly SyncEntry[]): Promise<readonly SyncEntry[]>;
}
/**
 * Creates an outbox. Each delivery signs every draft under the bridge key, splits the rows into
 * batches of at most 512 rows and `MAX_BATCH_BYTES`, seals them to the patient's mailbox address and deposits one frame.
 * No drafts means no deposit; a failed address lookup or deposit rejects.
 */
export declare function createOutbox(options: OutboxOptions): Outbox;
