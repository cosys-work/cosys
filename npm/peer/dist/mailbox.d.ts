import { type KeyFor } from './deps.js';
import { type DeviceIdentity } from './identity.js';
import { type Message } from './messages.js';
/**
 * A device's static X25519 mailbox key pair, with the identity's certificate over the public key.
 */
export interface MailboxKey {
    /** The X25519 public key senders seal to. */
    readonly publicKey: KeyFor<'mailbox'>;
    /** The X25519 secret key that opens what was sealed to `publicKey`. It is never sent anywhere. */
    readonly secretKey: KeyFor<'mailbox'>;
    /** The identity's signature over the public key. A peer checks this before sealing to it. */
    readonly certificate: Uint8Array;
}
/**
 * The device's mailbox key, deterministic in its identity seed.
 *
 * Deterministic on purpose: a phone restored from a `.tappbak` onto new hardware derives the
 * same mailbox key and can still open what the mirror was holding for it while it was gone —
 * which is the whole lost-device story ADR-02 §Backup exists for, extended one step.
 */
export declare function mailboxKey(identity: DeviceIdentity, label?: string): MailboxKey;
/** What a sender needs to know about a recipient it cannot talk to. */
export interface MailboxAddress {
    /** The recipient's Ed25519 identity key. */
    readonly identityKey: Uint8Array;
    /** The recipient's X25519 mailbox public key. */
    readonly mailboxKey: Uint8Array;
    /**
     * The identity's signature over `mailboxKey`. `sealForMailbox` throws when it does not verify.
     */
    readonly certificate: Uint8Array;
}
/**
 * **The mailbox key rotates every 30 days and at every revocation** (founder, 2026-10-24; ADR-16
 * §Open questions). What it bounds is said above: a mailbox secret that leaks opens only what was
 * sealed to it, so a key that changes monthly, and at once when a share ends, leaks at most one
 * window's frames, and none sealed after the share it was meant for had ended.
 *
 * A key is still derived, not stored: its label names the 30-day period and how many shares the
 * account has ended, and both are read from the clock and from the account's own log, so a phone
 * restored from a `.tappbak` derives the same keys and opens what was waiting. The honest limit:
 * **the identity seed derives every one of them**, past keys included, so rotation bounds a leaked
 * mailbox secret and not a leaked seed, which is ADR-03's to protect.
 */
export declare const MAILBOX_ROTATION_DAYS = 30;
/** The 30-day period a moment falls in, counted from the epoch. */
export declare function mailboxPeriod(at: number): number;
/** The label of the key current at `at`, for an account that had ended `revocations` shares. */
export declare function mailboxLabel(at: number, revocations: number): string;
/**
 * Every label that was current in the `windowMs` before `now`, newest first, with the original
 * unrotated label last: what a device keeps opening while frames sealed to an older key can
 * still be waiting (the frame life, ADR-15 §3). `revokedAt` is when each of the account's
 * revocations was made, in epoch milliseconds.
 */
export declare function mailboxLabelsHeld(now: number, revokedAt: readonly number[], windowMs: number): readonly string[];
/**
 * How long a key is still opened with after it stops being current: the frame life (ADR-15 §3)
 * and a day, for a frame deposited just before it expired and collected just after.
 */
export declare const MAILBOX_HOLD_MS: number;
/**
 * The labels a device remembers having published, newest first: the one its directory record
 * carries now and the one before it. Anything that is not a label is dropped, so whatever a
 * store hands back can be passed straight in.
 *
 * **Two, not one** (2026-11-02). A sender seals to whatever the directory said, and the directory
 * says what this device published at its last run, however long ago. A run publishes before it
 * collects, so a device back from longer than `MAILBOX_HOLD_MS` away has already replaced the
 * label its waiting frames were sealed to; the one before is what still opens them. TApp kept one
 * from 2026-10-24 to 2026-11-02 and lost that case to its own publish.
 */
export declare function rememberPublished(remembered: readonly unknown[], label: string): readonly string[];
/**
 * Every label a frame waiting at `now` can have been sealed to, newest first: what
 * `mailboxLabelsHeld` gives over `MAILBOX_HOLD_MS`, then the labels `rememberPublished` kept.
 *
 * `aheadMs` also holds the key that becomes current within that long after `now`. One device
 * needs none, since its own clock both publishes and opens. The clinic needs it: its computers
 * publish one record under one key, and the one whose clock runs ahead turns the key first.
 */
export declare function mailboxLabelsToOpen(now: number, revokedAt: readonly number[], published: readonly unknown[], aheadMs?: number): readonly string[];
/** The address a sender seals to for this identity, from its mailbox key under `label`. */
export declare function addressOf(identity: DeviceIdentity, label?: string): MailboxAddress;
/**
 * Seals messages for a peer who is not online, as one blob the mirror can hold.
 *
 * The blob is a session with one half: the same magic, the same handshake header, the same
 * chunk-sealed frames. A reader that can open a live session can open this, which is what
 * keeps `wire.ts` from growing a second format (ADR-03 §Revisit).
 */
export declare function sealForMailbox(identity: DeviceIdentity, to: MailboxAddress, messages: AsyncIterable<Message>, sessionId: string): AsyncIterable<Uint8Array>;
/** What `openFromMailbox` found in a blob: who sealed it, and the messages inside. */
export interface MailboxDelivery {
    /** The identity key the sender signed its handshake with. */
    readonly senderIdentityKey: Uint8Array;
    /**
     * The messages, opened as the iteration reads them. It throws at the end if the blob stopped
     * early.
     */
    readonly messages: AsyncIterable<Message>;
}
/**
 * Opens a blob the mirror was holding. Throws if it was not sealed to this device.
 *
 * `labels` are the keys this device still opens with (`mailboxLabelsHeld`); by default only the
 * original one. A blob names the key it was sealed to; one that names none was sealed by a build
 * from before rotation, to the original key.
 */
export declare function openFromMailbox(identity: DeviceIdentity, blob: AsyncIterable<Uint8Array>, labels?: readonly string[]): Promise<MailboxDelivery>;
/**
 * The mailbox, as an interface: one recipient's queue, seen from one side of it.
 *
 * ADR-15 §2 replaced the spike's in-memory blind mirror, and finding 8 is why — that mirror
 * authorised nothing, so anything could deposit for anyone and anyone who knew a public key
 * could collect that key's mail before the real device did. The replacement is a CouchDB
 * database per recipient key with a deposit allowlist and role-scoped tokens, and the shape of
 * *this* interface follows from how those tokens work: a token is scoped to one database and
 * one role, so an object here is always one mailbox seen from one side. A sender holds one
 * pointed at the recipient with a `deposit` token; the recipient holds one pointed at itself
 * with a `collect` token. There is no object that can do both, because there is no token that
 * can.
 *
 * **Purged after application, not on collection.** ADR-15 §3 says "purged on collection" and
 * the implementation is deliberately one step more careful: `collect` returns receipts, the
 * caller applies the frames to its own database, and only then calls `purgeCollected`. A phone
 * that dies between the two re-collects the same frames on the next drain, and the ULID merge
 * (ADR-14 finding 3) makes the second application a no-op. The other order loses mail to a
 * flat battery, which is the failure a patient would never see and never be able to report.
 */
/** What a purge needs to name a frame: CouchDB's document id and the revision collected. */
export interface MailboxReceipt {
    /** CouchDB's document id. */
    readonly id: string;
    /** The revision that was collected. */
    readonly rev: string;
}
/** One frame waiting in a mailbox, with the receipt that purges it. */
export interface MailboxItem {
    /** What `purgeCollected` takes to remove this frame. */
    readonly receipt: MailboxReceipt;
    /** The sealed blob, exactly as `sealForMailbox` produced it. */
    readonly blob: Uint8Array;
    /** The depositor's identity key, as the server recorded it for the allowlist check. */
    readonly from: string;
    /**
     * The mailbox service's receipt stamp over this frame's digest, as the depositor kept it beside the
     * frame (`mailbox-stamp.ts`). Unchecked: the receiver checks it against the service's key with
     * `mailboxStampTime`. Absent when the depositor asked for none.
     */
    readonly stamp?: unknown;
}
/**
 * One recipient's queue seen from one side: a depositor's or the owner's, as the token's role
 * allows.
 */
export interface Mailbox {
    /** Leaves one sealed blob for this mailbox's owner. Needs a `deposit`-scoped token. */
    deposit(blob: Uint8Array): Promise<void>;
    /** Everything waiting, oldest first. Needs a `collect`-scoped token. */
    collect(options?: {
        readonly limit?: number;
    }): Promise<readonly MailboxItem[]>;
    /** Removes collected frames for good. Called *after* the frames have been applied. */
    purgeCollected(receipts: readonly MailboxReceipt[]): Promise<void>;
    /** Blocks until mail arrives or the timeout passes. Returns what it found. */
    waitForMail(options?: {
        readonly timeoutMs?: number;
    }): Promise<readonly MailboxItem[]>;
}
/** A mailbox in a Map. Tests only — the real one authorises, and this cannot. */
export declare function createMemoryMailbox(): Mailbox & {
    readonly held: () => number;
};
