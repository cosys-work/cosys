import type { DirectoryRecord } from '../directory.js';
import type { SigningKey } from './provisioning.js';
/** One of the two whose mailbox it is, with a secret, and both of their public keys. */
export interface MailboxPair {
    /** Whose mailbox it is. */
    readonly recipient: Uint8Array;
    /** Who writes to it. */
    readonly depositor: Uint8Array;
}
/** The pass for one mailbox, as either of the two computes it. Throws for a key that shares no secret. */
export declare function mailboxPass(own: SigningKey, pair: MailboxPair): Uint8Array;
/** What a record lists for one depositor. `@cosys/mailbox` computes the same (`depositorEntry`). */
export declare function depositorEntry(depositor: Uint8Array, pass: Uint8Array): string;
/** How a mailbox is named after its recipient. `@cosys/mailbox` computes the same (`pairName`). */
export declare function pairName(pass: Uint8Array): string;
/** The entries `own` lists for these depositors, by key in hex. A key that is no point is left out. */
export declare function depositorEntries(own: SigningKey, depositors: readonly string[]): string[];
/** Whether this record lets `own` deposit: it lists the entry only the two of them can make. */
export declare function listsDepositor(own: SigningKey, record: DirectoryRecord): boolean;
/**
 * The scope of the mailbox these two share, for `createCouchMailbox` and a token (`MailboxScope`).
 *
 * A few keys can sign and still share no secret with anybody. Whoever sends one may not stop a run
 * that has other people's mailboxes to read, so the scope is then of a mailbox that only `own` could
 * name: nothing is ever in it, and no record lists an entry for it.
 */
export declare function pairScope(own: SigningKey, pair: MailboxPair): {
    readonly kind: 'peer';
    readonly peerKey: Uint8Array;
    readonly pass: Uint8Array;
};
