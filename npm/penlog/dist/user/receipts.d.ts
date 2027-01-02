/**
 * What a holder says once it has erased something. A receipt is **an attestation and no proof**: the
 * holder signs that the keys of these records are destroyed here, what is left that was made from them, and how many days a
 * backup may still have them. Nobody can tell from it that no other copy was kept, so never show it as proof.
 *
 * It is written open, since it names ids and no content, and has to be read by whoever asked.
 *
 * | role | points at |
 * | --- | --- |
 * | `answers` | the request it answers |
 * | `erased` | a record whose key was destroyed here |
 * | `remains` | a record that was asked for and is not erased, or that was made from one and still says something of it |
 *
 * @module
 */
import { type Kind } from '../kernel/kinds.js';
import type { Draft, SealedLog } from '../kernel/sealed.js';
export declare const ERASURE_RECEIPT = "erasure-receipt@1";
export declare const ANSWERS = "answers";
export declare const ERASED = "erased";
export declare const REMAINS = "remains";
/** What the body of a receipt says. */
export interface Receipt {
    /** `partial` when something `remains`. */
    readonly outcome: 'complete' | 'partial';
    /** For how many days after its stamp a backup of this holder may still have what was erased. */
    readonly backupDays: number;
}
/** The kind of a receipt. Give it to `kindsOf` with the app's own. */
export declare const ErasureReceipt: Kind<Receipt, Receipt, undefined>;
/**
 * The receipt for a request to erase these records, to append once they were redacted. The log is asked what became of each, so
 * that a receipt says only what holds here. It throws when none of them is erased.
 */
export declare function receiptOf(log: Pick<SealedLog, 'erasure'>, ids: readonly string[], by: {
    readonly stamp: number;
    /** The id of the request. */
    readonly answers: string;
    /** `backup.days` of the backup that this holder keeps, and 0 for one that keeps none. 31 when left out. */
    readonly backupDays?: number;
}): Promise<Draft>;
