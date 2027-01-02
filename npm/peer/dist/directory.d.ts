import { type DeviceIdentity } from './identity.js';
import { type SignedOperatorEntry } from './operator-directory.js';
import { type RotationRow } from './account/rotation.js';
/**
 * The directory: where a peer is, signed by the peer.
 *
 * ADR-15 §2 gives the directory one job and takes another away from it. It maps an identity to
 * its mailbox, its relay address and its certified mailbox key — and it **does not vouch for
 * anyone's public key**. Pairing is a QR plus a verification code (ADR-16), so a directory that
 * lied about a key would be caught by two people reading four words to each other, and a
 * directory that is compromised cannot insert itself into a conversation.
 *
 * That is why every record is signed by the identity it describes and verified here before a
 * single byte is sent anywhere it names. The server is trusted to *hold* records and to be
 * available; it is not trusted to have written them.
 *
 * The one thing a hostile directory can still do is withhold — return nothing, or return an old
 * record with a rotated key. It cannot read mail and cannot redirect it to a key it controls,
 * but it can make a peer unreachable. Availability is what ADR-15 §Context says these servers
 * are trusted for, and this is the shape of that trust when it is abused.
 */
export interface DirectoryRecord {
    /** The identity this record describes, lowercase hex. */
    readonly identity: string;
    /**
     * The mailbox prefix for this identity — `mbx-<hex>`. One mailbox hangs off it per
     * relationship (ADR-16 §2), so the full database name is this plus the depositor or the
     * allowed group, and a peer learns only the name of the one it is entitled to write to.
     */
    readonly mailbox: string;
    /** The static X25519 mailbox key (ADR-14 finding 4), base64. */
    readonly mailboxKey: string;
    /** The identity's signature over `mailboxKey`, base64 — `certifyTransportKey`. */
    readonly mailboxCertificate: string;
    /**
     * ~~iroh's `EndpointAddr` as the relay knows it, or null while the direct path is unbuilt.~~
     * *2026-09-23 (ADR-15 §9 step 3):* the iroh **endpoint id** alone, lowercase hex, or null when
     * this device cannot be dialled. Not the relay URL: every build dials through its own one relay,
     * and a relay named in somebody else's record would be a host this device could be steered to.
     * The id is derived from the identity (`irohEndpointId`) and is covered by this record's
     * signature, which is what ties the endpoint to the person. *(2026-12-01, PLAN M58-6: where she
     * listens, when it is not ours, is `operators`, by id for the same reason.)*
     */
    readonly endpoint: string | null;
    /**
     * Who may deposit: one entry for each, which only that depositor and this record's owner can make
     * or recognise (`couch/pair.ts`), so the record does not say who they are. `listsDepositor` asks it
     * of oneself. The server enforces it; this declares it.
     */
    readonly deposits: readonly string[];
    /**
     * Groups the patient has explicitly allowed to share a mailbox, and so to see that each other
     * wrote (ADR-16 §2). Absent or empty is the default and the norm: one mailbox per
     * relationship, and no peer able to tell that another peer exists.
     *
     * It lives in the *signed* record because it is a consent decision. A server that could add a
     * member to a group could undo the default, and nothing it says here is believed unless the
     * patient's own signature covers it.
     */
    readonly groups?: Readonly<Record<string, readonly string[]>>;
    /**
     * A bridge's one-time intake (ADR-22 §4, decided 2026-10-22): the pairing codes it offered, as
     * their digests (`pairingCodeDigest`), and the group mailbox a code opens. Whoever presents one
     * of these codes may leave one frame in that group, once, without being in `deposits`:
     * a bridge does not know a patient before the patient's first message. Absent on every record
     * but a bridge's, and then the record's bytes are what they were before it existed.
     */
    readonly intake?: DirectoryIntake;
    /**
     * **The operators whose relays she listens at** (ADR-38 §5; PLAN M58-6): the ids of listed
     * operator entries, her home relay's first. **Ids, never URLs**, for the reason `endpoint` gives:
     * a dialler maps each id onto an entry it verified against its own pinned directory keys, and an
     * id it holds no verified entry for names nothing, so her record cannot add a host to anyone's
     * list. Absent while she listens at ours, and then the record's bytes are what they were.
     */
    readonly operators?: readonly string[];
    /**
     * **This install carries health rows on nep.work topics** (ADR-37 §12 T3; PLAN M61-10): both
     * pairing ceremonies have run and it holds the native module. **Monotone**: an install that has
     * published it never takes it back, and a sender that has seen it keeps it. Only `true`; absent
     * while it has not moved, and then the record's bytes are what they were.
     */
    readonly onTopics?: true;
    /**
     * **She has moved to another key** (the patient app's ADR-03 S11b): the rotation record her old key
     * and her new key both signed, on the old key's record, which she publishes once more after she
     * makes the new key. A peer that looks her old key up learns where she went from it, as it would
     * from the record arriving beside her rows. It is believed only as a rotation **from this record's
     * key** that verifies, so neither the directory nor anyone without both keys can point her old key
     * anywhere. Absent until she moves, and then the record's bytes are what they were.
     */
    readonly movedTo?: RotationRow;
    /** ISO 8601. A record older than the client's tolerance is refused as stale. */
    readonly updatedAt: string;
}
/** A bridge's one-time intake, as published in its directory record (see `DirectoryRecord.intake`). */
export interface DirectoryIntake {
    /** The group the intake deposits into; `groups` names it, with no members. */
    readonly group: string;
    /**
     * The codes on offer, each as its digest (`pairingCodeDigest`) and the time it stops being
     * accepted, a parseable date string.
     */
    readonly offers: readonly {
        readonly digest: string;
        readonly until: string;
        /**
         * Open to anyone with the code, once each (2026-10-24, ADR-22 §5): the Nostr bridge's one
         * published offer, where the subject is the person's own Nostr key and not a code a lab
         * printed. Absent on a lab's one-time codes, whose bytes are what they were.
         */
        readonly reusable?: boolean;
    }[];
}
/** A directory record with its identity's signature over it. */
export interface SignedDirectoryRecord {
    /** The record the signature covers. */
    readonly record: DirectoryRecord;
    /** base64 Ed25519 over `recordBytes`. */
    readonly signature: string;
}
/**
 * Signs a record with the device's identity key. The `identity` and `mailbox` fields are filled in
 * from the key, so a device cannot sign a record naming another identity's mailbox.
 *
 * `deposits`, and the members of each group, are given as identity keys in hex. What is signed is an
 * entry for each (`couch/pair.ts`), so a record never carries the keys. A key no mailbox could be made
 * for is left out.
 */
export declare function signDirectoryRecord(identity: DeviceIdentity, record: Omit<DirectoryRecord, 'identity' | 'mailbox'>): SignedDirectoryRecord;
/**
 * Checks a record end to end before anything acts on it.
 *
 * Three things have to hold, and all three are about the same question — did the identity
 * itself say this? The signature must verify under the key the record claims to describe; the
 * mailbox name must be the one that key derives (so a record cannot point a sender at someone
 * else's database); and the mailbox key must carry the identity's own certificate, which is
 * what ADR-15 §2 means by "certified mailbox key".
 */
export declare function verifyDirectoryRecord(signed: SignedDirectoryRecord): boolean;
/** How `createDirectoryClient` reaches the directory server. */
export interface DirectoryClientOptions {
    /** The directory server's base URL; trailing slashes are dropped. */
    readonly server: string;
    /** The `fetch` to call. Defaults to the global one. */
    readonly fetch?: typeof globalThis.fetch;
    /** How long a lookup or a publish may take before it is aborted. Default 15 seconds. */
    readonly timeoutMs?: number;
    /** How old a record may be before it is refused. Default seven days. */
    readonly maxAgeMs?: number;
    /** The clock a record's age is measured against, in epoch milliseconds. Defaults to `Date.now`. */
    readonly now?: () => number;
}
/** A directory lookup or publish that failed, or a record that was refused; the message says which. */
export declare class DirectoryError extends Error {
    constructor(message: string);
}
/** What `createDirectoryClient` returns. Each method is described where it is implemented. */
export interface DirectoryClient {
    /**
     * Fetches the record for an identity key and returns it only once it verifies, describes that
     * identity and is no older than `maxAgeMs`. Rejects with `DirectoryError` otherwise, or when
     * the server has no record.
     */
    lookup(identityKey: Uint8Array): Promise<DirectoryRecord>;
    /**
     * `lookup`, with what travels **beside** the record (PLAN M58-6): the signed operator entries for
     * the ids her record names, as she sent them and the service held them. **Unread**: neither her
     * signature nor the service vouches for them; each is believed only once it verifies against the
     * directory keys the reader pins (`verifiedOperators`).
     */
    lookupWithEntries(identityKey: Uint8Array): Promise<{
        readonly record: DirectoryRecord;
        readonly entries: readonly unknown[];
    }>;
    /**
     * Signs this device's record and stores it on the server, resolving to what was stored.
     * Rejects with `DirectoryError` when the server refuses it.
     */
    publish(identity: DeviceIdentity, record: Omit<DirectoryRecord, 'identity' | 'mailbox'>, 
    /** The signed operator entries for the ids `record.operators` names, carried beside it. */
    entries?: readonly SignedOperatorEntry[]): Promise<SignedDirectoryRecord>;
    /**
     * The directory key's revocations of clinic listings the service holds (ADR-20 open question 1,
     * 2026-11-02), **unread**: the service is trusted to hold them, never to have written them, so
     * the app checks each against the keys it pins (`clinicRevokedProblem`). Rejects with
     * `DirectoryError` when the service does not answer with a list.
     */
    revoked(): Promise<readonly unknown[]>;
    /**
     * The catalogue's signed index the service holds (ADR-21 §4; PLAN M22-12), **unread**, or
     * `null` when it holds none: the app checks it against the keys it pins (`indexProblem`).
     * Rejects with `DirectoryError` when the service does not answer.
     */
    catalogueIndex(): Promise<unknown>;
}
/** A client for the directory server: looks peers' records up and publishes this device's own. */
export declare function createDirectoryClient(options: DirectoryClientOptions): DirectoryClient;
