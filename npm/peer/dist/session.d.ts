import { type DeviceIdentity } from './identity.js';
import { type AttachmentBody, type Cursor, type SyncEntry } from './messages.js';
import { type RowView } from './deps.js';
import type { SignedRelayOffer } from './relay-offer.js';
import type { PeerStore } from './store.js';
import { type ConnectionPath, type PeerReach, type PeerStream } from './transport.js';
/**
 * How long a session may go with nothing sent and nothing received before it is called
 * interrupted. A dropped connection already ends a session; a *silent* one did not. QUIC's
 * keepalives hold a connection open while both endpoints are alive, so a peer that accepted and
 * then stopped answering held the session, and with it the whole sync run, for as long as it
 * stayed silent: 52 minutes and longer on the Galaxy M16 in sitting 4 (2026-10-08). Idle, not
 * total, so a photograph that takes a while on a slow link is never cut short while its chunks
 * keep coming.
 */
export declare const SESSION_IDLE_MS = 60000;
/**
 * **The plugin catalogue's port** (ADR-21 §7, *Built from 2026-10-25*): what a phone holds of the
 * catalogue, offered to a peer, and what the peer offers back. A listing and a revocation are
 * signed by the operator and self-authenticating, so they pass between phones like gossip; a
 * module is asked for by the digest a listing the asker believes pins, and kept only when its
 * bytes are that digest, whoever sent them (§7: *"refuses a module whose digest is not the one
 * the listing pins, whoever sent it"*).
 *
 * The session knows nothing of plugins: it carries statements unread and checks a module's
 * digest, and the app's catalogue decides what any of it is.
 */
export interface CataloguePort {
    /** Every signed statement this side holds, to offer the peer. */
    statements(): Promise<readonly unknown[]>;
    /** The modules this side wants, by SHA-256 hex; at most `MAX_WANTED_MODULES` are asked for. */
    wantedModules(): Promise<readonly string[]>;
    /** A module's bytes by SHA-256 hex, when this side holds it. */
    readModule(sha256: string): Promise<Uint8Array | null>;
    /** Statements the peer sent, unread; returns how many were kept. */
    takeStatements(items: readonly unknown[]): Promise<number>;
    /** A module this side asked for, whose bytes are that digest; returns whether it was kept. */
    putModule(sha256: string, bytes: Uint8Array): Promise<boolean>;
}
/**
 * What `runSession` needs: this device's identity and store, what it will tell this peer, and which
 * side speaks first.
 */
/** Whether an arriving row may land: `SessionOptions.admit`. */
export type AdmitRow = (row: SyncEntry, entries: readonly unknown[]) => boolean;
/** Admits rows written under these device ids and no others. */
export declare function admitDevices(deviceIds: Iterable<string>): AdmitRow;
/**
 * Admits every row, whoever it says wrote it: for tests, and for a session between one person's own
 * devices.
 */
export declare const admitAny: AdmitRow;
export interface SessionOptions {
    /** This device's identity, which signs its half of the handshake. */
    readonly identity: DeviceIdentity;
    /** Where rows are read from to send and applied to as they arrive. */
    readonly store: PeerStore;
    /**
     * What this device is willing to tell this peer (§2). Applied before sealing. Null, which is what
     * `viewForState` gives when nothing was granted, sends none of this device's logs and still takes
     * what the peer sends.
     */
    readonly view: RowView | null;
    /**
     * Whether this store is a record this device **authors in** (ADR-15 §4, ADR-18 §1, §7).
     *
     * ADR-15 §4: *"A device forwards only logs authored under its own identity … the daughter's
     * phone never re-shares what it received from her mother, under any view, so the patient's
     * projection is enforced by the patient's software and nobody else's."* §Rejected says the
     * spike's forward-everything behaviour is replaced by that invariant — and until 2026-09-21
     * nothing implemented it: `outgoing()` iterated every device log the store held, so a
     * daughter who held her mother's record and also paired with her brother would have sent her
     * mother's rows onward, projected under the brother's view rather than her mother's.
     *
     * **It is a boolean rather than a list of device ids**, and ADR-18 §1 is why. An account is a
     * database, so every log inside one is the same person's: on a `mine` account they are the
     * patient's own, including logs restored from an older phone under a different `device_id` —
     * which a list of ids would have broken, because ADR-15 §4 explicitly covers the restored
     * phone. On a `held` account none of them are, and there is nothing to send.
     *
     * **Required, with no default.** A default of `true` is the behaviour this replaces, waiting
     * for somebody to forget; a default of `false` is a patient whose sharing silently stopped.
     */
    readonly authors: boolean;
    /**
     * Whether this side speaks first. The initiator picks the session id and the responder takes the
     * one it is sent.
     */
    readonly isInitiator: boolean;
    /** Whether to ask for attachment bytes. A phone on a metered connection may not. */
    readonly wantAttachments?: boolean;
    /**
     * Digests this side already holds, so the peer does not send them again (`haveAttachments`).
     *
     * Added 2026-09-23 with the direct transport (ADR-15 §9 step 3). The field has been on the
     * wire since the spike and the session always sent it empty, which was harmless while every
     * attachment it could be sent was one for a row in the same session. It stops being harmless
     * with `offerAttachments` below: a photograph offered on every direct session to a peer who
     * already has it would be the whole file, every time. Advisory and bounded, as the schema says.
     */
    readonly heldAttachments?: readonly string[];
    /**
     * Attachments to send for rows the peer **already holds**, beyond those for rows sent now.
     *
     * The mailbox cannot carry a photograph (ADR-15 §9, *"a `full` grant's photographs wait for
     * step 3"*), so a row delivered by the mailbox reaches a caregiver without its bytes. When a
     * direct session later runs, the peer's cursor is already past that row and the session would
     * never select it again, so without this *waiting for step 3* would mean waiting for ever.
     * The caller decides which attachments these are and has already asked the view about each
     * row, by `attachmentsTravel` (2026-10-30: per row, so a post's photograph offered to a cohort
     * member whose view carries no attachments still goes, through a view that answers per row).
     * A view that carries none and has no per-row answer is offered nothing; the session skips any
     * digest the peer said it holds.
     */
    readonly offerAttachments?: readonly AttachmentBody[];
    /**
     * Files of rows **this side signed itself**, sent to a peer that holds the rows, whatever
     * `authors` and the view say (2026-11-02, ADR-20 §16 as amended; PLAN M27-4). `authors` and the
     * view guard a record this side holds for someone else; these are this side's own: a clinic's
     * clip for an education row it signed, which reached the phone by the mailbox without its bytes.
     * The caller names only such files. The session skips any digest the peer said it holds.
     */
    readonly ownAttachments?: readonly AttachmentBody[];
    /**
     * Rows this side owes the peer, sent as they are after its own logs, whatever `authors` and the
     * view say (ADR-35 §7; PLAN M51-8): what a clinic signed for her, its erasure receipts, the
     * requests it co-signed. `authors` and the view guard a record this side holds for someone else;
     * these are already the peer's to have, and the caller names only such rows. They travel with no
     * view name, as a mailbox deposit's do, so the peer's record of what this side shares is not
     * touched; the peer keeps one copy of each id, so a row that also came by the mailbox is skipped.
     */
    readonly owedRows?: readonly SyncEntry[];
    /** What travels beside the owed rows (a clinic's own listing beside a co-signed request). */
    readonly owedEntries?: readonly unknown[];
    /**
     * This device's own offer to relay for its paired people, told to this peer (`relay-offer.ts`).
     * Never one that came from somebody else: the reader refuses an offer its sender did not sign.
     */
    readonly relayOffer?: SignedRelayOffer;
    /**
     * Statements this side's account puts beside every batch it sends under its view, after what the
     * view puts there, as room allows (`MAX_BATCH_ENTRIES`): the account's signed install rows (ADR-34
     * §4 as amended; PLAN M48-2), as a mailbox deposit carries them. Absent, none.
     */
    readonly besideEntries?: readonly unknown[];
    /**
     * How far this side's own record says it has read each log for this peer, under the share it
     * sends under now (B6-02). The peer's cursor is the highest row it holds from a log, and a
     * narrower view before this one may have sent it a later row while passing over earlier ones: a
     * post under the posts route alone, then a share that lets readings through. Each log is sent
     * from the lower of the two, so what the share lets through from before still goes; rows the
     * peer holds arrive again and are skipped by id. A log this map does not name is sent from the
     * peer's cursor; one it names as null, from its first row. Absent, the peer's cursor alone.
     */
    readonly sendFrom?: ReadonlyMap<string, string | null>;
    /**
     * Whether to say how many rows of each log the peer should already hold, so it can tell when it is
     * short (`SyncResult.behind`). Default true. It reads each log below the peer's cursor, so an app
     * whose writer always takes a new id from `nextRowTime` may turn it off.
     */
    readonly countHeld?: boolean;
    /**
     * Device logs to ask for from their first row, whatever this store holds of them: the ones the last
     * session named in `behind`. Rows already held arrive again and are skipped by id.
     */
    readonly askWhole?: Iterable<string>;
    /**
     * Called with what each arriving batch carried beside its rows, **before** those rows are
     * admitted, so a statement that changes who may write here (an install's retirement) is in
     * force for them. Absent, entries are read only by `admit`.
     */
    readonly takeEntries?: (entries: readonly unknown[]) => Promise<void>;
    /**
     * Whether an arriving row may land here at all, asked of each row after it parses and before
     * anything is written or acted on. A refused row is counted as rejected.
     *
     * Added 2026-09-23 for the direct transport, because ADR-17's erasure work found that where a
     * destructive row lands matters and only the app knows where that is: a `revoke` or an
     * `erasure_request` names device ids the *sender* chose, so on an account that authors they
     * would name the patient's own rows. `src/data/peer/sync.ts` refuses them there for the
     * mailbox, and hands the same rule in here so a live session cannot be the way round it.
     *
     * **Rows are not signed one by one**: the session proves who is at the other end, and only this
     * says whose rows they may bring. **Required, with no default** (2026-12-27): any default takes
     * rows in the name of a device the peer does not own, and says nothing. `admitDevices` names the
     * devices a peer may write for; `admitAny` is for tests and for a person's own devices, which may
     * bring back rows this one lost. `entries` are the statements the batch carried beside its rows
     * (`batchBodySchema`), which a row such as a forwarded lab result is checked against.
     */
    readonly admit: AdmitRow;
    /**
     * Whether the stop-and-remove revocations that arrive remove rows here: all of them, or none.
     * Default: all when `authors` is false, and when it is true all but those addressed to someone
     * else. On her own account those are her own farewells to other people, and a second device of hers
     * that honoured one would delete her record.
     */
    readonly honourRevocations?: boolean;
    /**
     * The stop-and-remove revocations this side has already honoured, and where to keep the ones a
     * session honours (PLAN M50-10; `honourRevocations`). Absent, each delivery honours every one
     * it carries, as before.
     */
    readonly honoured?: {
        readonly held: () => Promise<ReadonlySet<string>>;
        readonly keep: (ids: readonly string[]) => Promise<void>;
    };
    /**
     * The plugin catalogue, when this side speaks it (`CataloguePort`). Absent, the session neither
     * offers nor asks for anything of it, and tells the peer so by leaving `catalogue` off its
     * cursors.
     */
    readonly catalogue?: CataloguePort;
    /** The session id the initiator sends. Default a fresh ULID; a responder ignores it. */
    readonly sessionId?: string;
    /** Rows per read from the store. Default 200. */
    readonly batchRows?: number;
    /** The clock, in ms, that `timings` is measured on. Default `Date.now`. */
    readonly now?: () => number;
    /** Silence after which the session is interrupted. Default `SESSION_IDLE_MS`. */
    readonly idleMs?: number;
}
/**
 * What one session did: whether it finished, what crossed in each direction, and where each device
 * log stands.
 */
export interface SyncResult {
    /** `complete` means both sides said `done`; anything else is a dropped call, not a fault. */
    readonly status: 'complete' | 'interrupted';
    /** The identity key the peer signed its handshake with. */
    readonly peerIdentityKey: Uint8Array | null;
    /** How the connection ran, as the stream reported it when the session ended. */
    readonly path: ConnectionPath;
    /**
     * Where the peer was reached on an IP path when the session ended, or null over a relay or a
     * transport with no addresses (PLAN M58-7 (c)): what the sync keeps as her known addresses.
     */
    readonly reach: PeerReach | null;
    /** Rows and attachments this side sent, and the sealed bytes it wrote after the handshake. */
    readonly sent: {
        readonly rows: number;
        readonly attachments: number;
        readonly bytes: number;
    };
    /**
     * What arrived: rows in batches; of those, how many were inserted, already held (`skipped`) or
     * refused (`rejected`, which also counts attachments not stored); attachments stored, and their
     * chunk bytes.
     */
    readonly received: {
        readonly rows: number;
        readonly inserted: number;
        readonly skipped: number;
        readonly rejected: number;
        readonly attachments: number;
        readonly bytes: number;
        /** Rows this session destroyed because a peer revoked them (ADR-16 §1). */
        readonly revoked: number;
    };
    /**
     * What of the plugin catalogue crossed: statements sent and kept, modules sent and kept. All
     * zero when either side does not speak it.
     */
    readonly catalogue: {
        readonly statementsSent: number;
        readonly statementsKept: number;
        readonly modulesSent: number;
        readonly modulesKept: number;
    };
    /** Where each device log stands once the session ends. ADR-14 §Owed measurements. */
    readonly cursors: readonly Cursor[];
    /**
     * What the peer said it held when the session began, per device log; empty if it never said.
     *
     * The receiver's `max(id)` is durable and crash-correct (finding 3), so this is a floor the
     * sender may move its own store-and-forward cursor up to: every row at or below it is a row
     * the peer already has, whichever transport carried it.
     */
    readonly peerHave: readonly Cursor[];
    /**
     * How far this side's send loop read each device log, dropped rows included; empty unless the
     * session completed.
     *
     * The direct-path counterpart of the mailbox's *"the cursor moves only after the server took
     * the frame"*: every row up to here was either sealed onto a stream both sides then finished,
     * or dropped by the view. It is not proof the peer applied them (a phone that dies between
     * reading and writing loses them), and the next direct session repairs that from the peer's own
     * cursor, which is the same repair the mailbox relies on.
     */
    readonly sentThrough: readonly Cursor[];
    /**
     * Logs of the peer's that this side holds fewer rows of than the peer says it should, and by how
     * many. A row written under an id lower than one already sent is behind the cursor, so no session
     * sends it by itself: pass these ids as `askWhole` to the next one. Rows this side refused or
     * erased count too, so a log that is still named after that is short on purpose. Empty when nothing
     * is missing, or when the peer did not say (`countHeld`, or an older build).
     */
    readonly behind: readonly {
        readonly deviceId: string;
        readonly rows: number;
    }[];
    /**
     * Rows this side could not send at all, by id: each is larger than a message may be by itself.
     * The session goes on without them, and no later one will carry them either.
     */
    readonly tooLarge: readonly string[];
    /** The view name the peer's batches declared (ADR-18 §6), or null if none did. */
    readonly peerView: string | null;
    /**
     * The relay the peer offers, unchecked, null when it offers none, or undefined when it never said
     * (the session broke first). Check it with `relayOfferProblem` before keeping it.
     */
    readonly peerRelayOffer: unknown;
    /** How long the session took, in ms from when it started. */
    readonly timings: {
        /** Dial answered to both handshakes verified — "pairing to first byte", the app's half. */
        readonly handshakeMs: number;
        readonly firstMessageMs: number | null;
        readonly totalMs: number;
    };
    /** Why an interrupted session stopped. Never key material (ADR-03 rule 8). */
    readonly reason?: string;
}
export declare function runSession(stream: PeerStream, options: SessionOptions): Promise<SyncResult>;
/** Exported for the harness: the container's chunk size, which bounds a send's memory. */
export declare const SESSION_CHUNK_BYTES: number;
