import {
  bytesToHex,
  concatBytes,
  createByteReader,
  sha256 as sha256Digest,
  STREAM_CHUNK_BYTES,
  ulid,
  x25519,
} from './deps.ts';
import {
  deriveSessionKeys,
  verifyHello,
  signHello,
  type DeviceIdentity,
  type HandshakeHalf,
} from './identity.ts';
import {
  MAX_STATEMENTS,
  MAX_WANTED_MODULES,
  MESSAGE_TYPE,
  MODULE_MAX_BYTES,
  ProtocolError,
  syncEntrySchema,
  type AttachmentBody,
  type Cursor,
  type Message,
  type SyncEntry,
} from './messages.ts';
import {
  attachmentsTravel,
  companionsOf,
  projectsItself,
  readVersions,
  type RowView,
} from './deps.ts';
import type { SignedRelayOffer } from './relay-offer.ts';
import { honourRevocations, revokedPeer } from './revocation.ts';
import type { PeerStore } from './store.ts';
import { PeerStreamError, type ConnectionPath, type PeerReach, type PeerStream } from './transport.ts';
import {
  encodeHandshake,
  frameHandshake,
  fitsMessage,
  MAX_BATCH_BYTES,
  openMessages,
  packBatch,
  readHandshake,
  sealMessages,
  wireRowBytes,
} from './wire.ts';
import { environment } from './environment.ts';
import { downgradeView } from './versions.ts';

/**
 * One sync, end to end: greet, say how far you have got, send what the other side lacks.
 *
 * The shape is the one ADR-14 §3 predicted — *"the sync layer can be a few hundred lines on
 * either transport"* — and the reason it stays that size is that three hard problems were
 * already solved elsewhere and are not re-solved here:
 *
 * - **Conflicts** do not exist. ADR-02 §Backup: "two rows with the same ULID are the same row,
 *   and a ULID is not guessed twice." There is no merge function in this file.
 * - **Resume** is not state. `store.ts` explains why the cursor is `max(id)` per device log
 *   and therefore cannot drift; an interrupted session needs no repair, only a redial.
 * - **The container** is `.tappbak`'s (`wire.ts`), so authentication, chunking and truncation
 *   detection arrive already written and already tested.
 *
 * What is left is a handshake, two pumps and a projection — and the pumps are symmetric, so a
 * session does not have a client and a server, only an initiator who spoke first.
 */

/** Rows per read. `PAGE_ROWS` in the backup, and the same reasoning: a page is not a load. */
const BATCH_ROWS = 200;

/**
 * How long a session may go with nothing sent and nothing received before it is called
 * interrupted. A dropped connection already ends a session; a *silent* one did not. QUIC's
 * keepalives hold a connection open while both endpoints are alive, so a peer that accepted and
 * then stopped answering held the session, and with it the whole sync run, for as long as it
 * stayed silent: 52 minutes and longer on the Galaxy M16 in sitting 4 (2026-10-08). Idle, not
 * total, so a photograph that takes a while on a slow link is never cut short while its chunks
 * keep coming.
 */
export const SESSION_IDLE_MS = 60_000;

/**
 * Bytes per attachment message.
 *
 * A message is a sealed chunk and a chunk is at most 64 KiB (`wire.ts`), so this is half the
 * ceiling rather than all of it: a phone that is also holding a Tier 1 model has better uses
 * for the other half (ADR-05 §G).
 */
const ATTACHMENT_CHUNK_BYTES = 32 * 1024;

/** `cursorsBodySchema` refuses more than these, so no more is ever sent. */
const MAX_HAVE_ATTACHMENTS = 1024;
const MAX_HAVE_LOGS = 512;

type CursorsMessage = Extract<Message, { readonly type: typeof MESSAGE_TYPE.cursors }>;

/**
 * The opening message, cut to what the peer's schema and one message take. Both lists only save
 * sending things twice, so what is left off costs bytes: files first, then logs.
 */
function fitCursors(message: CursorsMessage): CursorsMessage {
  let have = message.body.have.slice(0, MAX_HAVE_LOGS);
  let haveAttachments = message.body.haveAttachments.slice(0, MAX_HAVE_ATTACHMENTS);
  for (;;) {
    const cut: CursorsMessage = { ...message, body: { ...message.body, have, haveAttachments } };
    if (fitsMessage(cut) || (have.length === 0 && haveAttachments.length === 0)) return cut;
    if (haveAttachments.length > 0)
      haveAttachments = haveAttachments.slice(0, Math.floor(haveAttachments.length * 0.75));
    else have = have.slice(0, Math.floor(have.length * 0.75));
  }
}

/** The most JSON one `statements` message carries, leaving room for its envelope. */
const STATEMENTS_MESSAGE_BYTES = 48 * 1024;
/**
 * A statement larger than this is not offered. A plugin's listing is a few hundred bytes; a form's
 * carries the form, forty fields in two languages at most (`@cosys/forms`), which fits.
 */
const STATEMENT_MAX_BYTES = 40 * 1024;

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
export function admitDevices(deviceIds: Iterable<string>): AdmitRow {
  const known = new Set(deviceIds);
  return (row) => known.has(row.deviceId);
}

/**
 * Admits every row, whoever it says wrote it: for tests, and for a session between one person's own
 * devices.
 */
export const admitAny: AdmitRow = () => true;

/** What a null view stands for: nothing leaves. */
const NOTHING: RowView = { name: 'none', attachments: false, project: () => null };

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
  readonly sent: { readonly rows: number; readonly attachments: number; readonly bytes: number };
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
  readonly behind: readonly { readonly deviceId: string; readonly rows: number }[];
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

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // A rejection that nobody has awaited yet is not an unhandled rejection here: the sending
  // pump always awaits it, and Node only complains if the turn ends with no handler attached.
  promise.catch(() => {});
  return { promise, resolve, reject };
}

/**
 * Runs one session over an already-dialled stream.
 *
 * Never throws for a network reason. A peer that hangs up mid-attachment, a handshake that
 * never arrives, a tunnel — all of them return `status: 'interrupted'` with what did land,
 * because at this layer they are the same event and the recovery for all of them is to dial
 * again later. It still throws for a protocol or cryptographic failure, which is a different
 * thing entirely: a peer that cannot be authenticated is not a peer having a bad signal.
 */
/** Rows in one batch of owed rows: the batch schema's cap. */
const MAX_OWED_BATCH_ROWS = 512;

export async function runSession(stream: PeerStream, options: SessionOptions): Promise<SyncResult> {
  if (typeof options.admit !== 'function')
    throw new TypeError('runSession needs `admit`: whose rows this peer may bring');
  const guard = quietGuard(stream, options.idleMs ?? SESSION_IDLE_MS);
  try {
    return await runGuarded(guard.stream, options);
  } finally {
    guard.stop();
  }
}

/**
 * The stream, with a deadline on silence. Every send and every received chunk re-arms it; when
 * it expires the pending send or read fails with `PeerStreamError`, which the session reports as
 * `interrupted` (or, during the handshake, throws to a caller that falls back to the mailbox),
 * and the stream is closed underneath it.
 */
function quietGuard(stream: PeerStream, idleMs: number): { stream: PeerStream; stop(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let fail: (error: PeerStreamError) => void = () => {};
  const tripped = new Promise<never>((_resolve, reject) => {
    fail = reject;
  });
  // Nobody may be waiting when it trips; the next race still observes the rejection.
  tripped.catch(() => {});
  let stopped = false;
  const arm = () => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      fail(new PeerStreamError('the peer went quiet'));
      void stream.close().catch(() => {});
    }, idleMs);
  };
  const guarded = <T>(work: Promise<T>): Promise<T> => Promise.race([work, tripped]);

  arm();
  return {
    stream: {
      remoteKey: stream.remoteKey,
      path: () => stream.path(),
      ...(stream.reach === undefined ? {} : { reach: stream.reach }),
      async send(bytes) {
        arm();
        await guarded(stream.send(bytes));
        arm();
      },
      finish: () => guarded(stream.finish()),
      receive() {
        const inner = stream.receive()[Symbol.asyncIterator]();
        return {
          [Symbol.asyncIterator]() {
            return {
              async next() {
                const result = await guarded(inner.next());
                arm();
                return result;
              },
              async return() {
                return (await inner.return?.()) ?? { done: true as const, value: undefined };
              },
            };
          },
        };
      },
      close: () => stream.close(),
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

async function runGuarded(stream: PeerStream, options: SessionOptions): Promise<SyncResult> {
  const now = options.now ?? (() => environment().now());
  const started = now();
  const batchRows = options.batchRows ?? BATCH_ROWS;
  const shares = options.view ?? NOTHING;
  const authors = options.authors && options.view !== null;
  const me = bytesToHex(options.identity.publicKey);
  const honours = (row: SyncEntry): boolean =>
    options.honourRevocations ?? (!options.authors || (revokedPeer(row) ?? me) === me);
  const askWhole = new Set(options.askWhole ?? []);
  const tooLarge: string[] = [];

  const sent = { rows: 0, attachments: 0, bytes: 0 };
  const received = {
    rows: 0,
    inserted: 0,
    skipped: 0,
    rejected: 0,
    attachments: 0,
    bytes: 0,
    revoked: 0,
  };
  const catalogue = { statementsSent: 0, statementsKept: 0, modulesSent: 0, modulesKept: 0 };
  let firstMessageMs: number | null = null;
  let reason: string | undefined;
  let peerSaidDone = false;
  let weSaidDone = false;

  let peerHave: readonly Cursor[] = [];
  let peerView: string | null = null;
  let peerRelayOffer: unknown;
  const readThrough = new Map<string, string>();
  const behind = new Map<string, number>();

  const reader = createByteReader(stream.receive());

  // What this side told the peer it holds, exactly as sent, and what it committed during the
  // session. An attachment message for one of these digests arrives without bytes (below).
  let advertised: ReadonlySet<string> = new Set();
  const committed = new Set<string>();

  // Seeded from the app's CSPRNG (`expo-crypto`, via `deps.ts`). Unseeded, `@noble` reaches for
  // `globalThis.crypto`, which Hermes does not have: the first real sync on a Galaxy M16 threw
  // here while every Node test passed (2026-09-23).
  const ephemeral = x25519.keygen(environment().random(32));
  const nonceBase = environment().random(16);

  const mine = (sessionId: string): HandshakeHalf => ({
    identityKey: options.identity.publicKey,
    ephemeralKey: ephemeral.publicKey,
    nonceBase,
    signature: signHello(options.identity, sessionId, ephemeral.publicKey, nonceBase),
  });

  // The initiator names the session and speaks first; the responder answers under that name,
  // which is what binds the two halves into one transcript.
  let sessionId: string;
  let myHelloBytes: Uint8Array;
  let peer: Awaited<ReturnType<typeof readHandshake>>;

  if (options.isInitiator) {
    sessionId = options.sessionId ?? ulid(environment().now());
    myHelloBytes = encodeHandshake({ sessionId, role: 'initiator', half: mine(sessionId) });
    await stream.send(frameHandshake(myHelloBytes));
    peer = await readHandshake(reader);
    if (peer.sessionId !== sessionId || peer.role !== 'responder') {
      throw new ProtocolError('the peer answered a different session');
    }
  } else {
    peer = await readHandshake(reader);
    if (peer.role !== 'initiator') throw new ProtocolError('both sides tried to initiate');
    sessionId = peer.sessionId;
    myHelloBytes = encodeHandshake({ sessionId, role: 'responder', half: mine(sessionId) });
    await stream.send(frameHandshake(myHelloBytes));
  }

  if (!verifyHello(sessionId, peer.half)) {
    throw new ProtocolError('the peer did not sign its own handshake');
  }
  // ADR-14 §2: identity is ours. The transport authenticated *a* key; this is the check that
  // it is the key the application knows the peer by, and not merely someone who can dial.
  if (
    stream.remoteKey.length === peer.half.identityKey.length &&
    !stream.remoteKey.every((byte, index) => peer.half.identityKey[index] === byte)
  ) {
    throw new ProtocolError('the peer signed with an identity the transport did not present');
  }

  const keys = deriveSessionKeys({
    ephemeralSecret: ephemeral.secretKey,
    peerEphemeralKey: peer.half.ephemeralKey,
    initiatorHello: options.isInitiator ? myHelloBytes : peer.bytes,
    responderHello: options.isInitiator ? peer.bytes : myHelloBytes,
    isInitiator: options.isInitiator,
  });
  const handshakeMs = now() - started;

  const peerCursors = deferred<{
    have: readonly Cursor[];
    wantAttachments: boolean;
    haveAttachments: readonly string[];
    catalogue?: { readonly wantModules: readonly string[] };
    payloadVersions?: Readonly<Record<string, number>>;
  }>();

  // The modules this side asks for, exactly as sent: a module message for any other digest is
  // read past and dropped.
  const wanted = new Set(
    options.catalogue === undefined
      ? []
      : [...new Set(await options.catalogue.wantedModules())].slice(0, MAX_WANTED_MODULES),
  );

  /** How many rows of one log, up to and including `last`, the view shows under their own ids. */
  async function shownThrough(deviceId: string, last: string, view: RowView): Promise<number> {
    let shown = 0;
    let after: string | null = null;
    for (;;) {
      const rows: readonly SyncEntry[] = await options.store.rowsSince(deviceId, after, batchRows);
      for (const row of rows) {
        if (row.id > last) return shown;
        if (view.project(row)?.id === row.id) shown += 1;
      }
      if (rows.length < batchRows) return shown;
      after = rows[rows.length - 1]!.id;
    }
  }

  /** What we will say, in order. Blocks once on the peer's cursors, then streams. */
  async function* outgoing(): AsyncIterable<Message> {
    const greeting = fitCursors({
      type: MESSAGE_TYPE.cursors,
      body: {
        have: (await options.store.cursors()).filter((cursor) => !askWhole.has(cursor.deviceId)),
        wantAttachments: options.wantAttachments ?? true,
        haveAttachments: [...new Set(options.heldAttachments ?? [])],
        ...(options.catalogue === undefined ? {} : { catalogue: { wantModules: [...wanted] } }),
        // The payload versions this build reads, so the peer downgrades nothing it need not (M30-5).
        ...(Object.keys(readVersions()).length === 0
          ? {}
          : { payloadVersions: { ...readVersions() } }),
        ...(options.relayOffer === undefined ? {} : { relayOffer: options.relayOffer }),
      },
    });
    advertised = new Set(greeting.body.haveAttachments);
    yield greeting;

    const want = await peerCursors.promise;
    // What leaves goes as the payload versions the peer reads (PLAN M30-5).
    const view = downgradeView(shares, want.payloadVersions ?? {});
    const wantedFrom = new Map(want.have.map((cursor) => [cursor.deviceId, cursor.lastUlid]));
    const sentIds: string[] = [];
    let batches = 0;

    // ADR-15 §4's forwarding invariant, and the only place it can be enforced: a projection
    // narrows a row, and nothing narrows a row that should not have been selected at all.
    for (const cursor of authors ? await options.store.cursors() : []) {
      let after = lowerCursor(
        wantedFrom.get(cursor.deviceId) ?? null,
        options.sendFrom,
        cursor.deviceId,
      );
      if (after !== null && options.countHeld !== false) {
        const before = await shownThrough(cursor.deviceId, after, view);
        if (before > 0) {
          batches += 1;
          yield {
            type: MESSAGE_TYPE.batch,
            body: { deviceId: cursor.deviceId, after, rows: [], view: shares.name, before },
          };
        }
      }
      for (;;) {
        const rows = await options.store.rowsSince(cursor.deviceId, after, batchRows);
        if (rows.length === 0) break;
        const batchStart = after;
        after = rows[rows.length - 1]!.id;
        readThrough.set(cursor.deviceId, after);

        // The projection happens here, before anything is sealed, and it is the only place a
        // row can be narrowed. There is no path from `store` to `stream` that misses it.
        const projected: SyncEntry[] = [];
        for (const row of rows) {
          const shown = view.project(row);
          if (shown === null) continue;
          projected.push(shown);
          // A row's attachments follow it only when it travels as itself: a retraction under a
          // correction's id is news about the correction, and its photographs stay here. And
          // only when the view says this row's files go (`attachmentsTravel`, 2026-10-30): a
          // view with no answer for the row falls back to its own per-view rule.
          if (projectsItself(shares, row) && attachmentsTravel(shares, row)) sentIds.push(row.id);
        }

        // A batch is one sealed chunk, so it is filled by bytes rather than by row count: a
        // hundred notes and a hundred readings are not the same size, and the row count that
        // fits one would overflow the other.
        let held: SyncEntry[] = [];
        let heldBytes = 0;
        let heldAfter = batchStart;

        const flush = (): readonly Message[] => {
          if (held.length === 0) return [];
          // The view's name travels with the rows, as it does in a mailbox deposit, so the
          // receiving screens can tell "not shared" from "nothing yet" (ADR-18 §6). Beside them
          // goes what the view puts there (a lab bridge's entry), once each.
          const packed = packBatch(
            { deviceId: cursor.deviceId, after: heldAfter, rows: held, view: shares.name },
            (rows) => companionsOf(shares, rows),
            options.besideEntries,
          );
          tooLarge.push(...packed.tooLarge);
          heldAfter = held[held.length - 1]!.id;
          sent.rows += held.length - packed.tooLarge.length;
          batches += packed.messages.length;
          held = [];
          heldBytes = 0;
          return packed.messages;
        };

        for (const row of projected) {
          const size = wireRowBytes(row);
          if (held.length > 0 && heldBytes + size > MAX_BATCH_BYTES) {
            yield* flush();
          }
          held.push(row);
          heldBytes += size;
        }
        yield* flush();
        if (rows.length < batchRows) break;
      }
    }

    // What this side owes the peer (`owedRows`), in batches of its own, under the same byte cap.
    const owed = [...(options.owedRows ?? [])];
    const owedEntries = options.owedEntries ?? [];
    for (let start = 0; start < owed.length;) {
      const rows: SyncEntry[] = [];
      let bytes = 0;
      while (start < owed.length && rows.length < MAX_OWED_BATCH_ROWS) {
        const size = wireRowBytes(owed[start]!);
        if (rows.length > 0 && bytes + size > MAX_BATCH_BYTES) break;
        rows.push(owed[start]!);
        bytes += size;
        start += 1;
      }
      const packed = packBatch(
        { deviceId: options.identity.deviceId, after: null, rows },
        () => owedEntries,
      );
      tooLarge.push(...packed.tooLarge);
      sent.rows += rows.length - packed.tooLarge.length;
      yield* packed.messages;
    }

    // **One empty batch to say what the window is**, when nothing else would (ADR-18 §6). The
    // mailbox does this on its first deposit; a live session is cheap enough to do it every
    // time, and a receiver that already knows is told the same fact again.
    if (authors && batches === 0) {
      yield {
        type: MESSAGE_TYPE.batch,
        body: {
          deviceId: options.identity.deviceId,
          after: null,
          rows: [],
          view: shares.name,
        },
      };
    }

    if (want.wantAttachments) {
      const held = new Set(want.haveAttachments);
      // The caller asked the view about each offered file's row (`offerAttachments`), which a
      // view that answers per row is trusted to have had asked; a view that carries none and has
      // no per-row answer is offered nothing, whatever the caller passed.
      const offers = shares.attachments || shares.rowAttachments !== undefined;
      const offered = [
        ...(authors && offers ? (options.offerAttachments ?? []) : []),
        ...(options.ownAttachments ?? []),
      ];
      const queued = new Set<string>();
      const announced = new Set<string>();
      for (const item of [...(await options.store.attachmentsFor(sentIds)), ...offered]) {
        if (announced.has(item.id)) continue;
        announced.add(item.id);
        // **The digest names the bytes, not the attachment** (2026-10-16, the review of PR #121).
        // Two entries can carry the same file, and skipping the second because its bytes were
        // already there dropped its metadata too, so the peer never learned the entry had a file.
        // The metadata always goes; the bytes go once, and not at all to a peer that holds them.
        // The receiver reads the same two sets, so it knows when no bytes will follow.
        yield { type: MESSAGE_TYPE.attachment, body: item };
        if (held.has(item.sha256) || queued.has(item.sha256)) continue;
        queued.add(item.sha256);
        for await (const chunk of options.store.readAttachment(item.sha256)) {
          // Re-cut whatever the store hands back: a store is free to read a file in the size
          // that suits its disk, and the wire's size is not its business.
          for (let offset = 0; offset < chunk.length; offset += ATTACHMENT_CHUNK_BYTES) {
            yield {
              type: MESSAGE_TYPE.chunk,
              bytes: chunk.subarray(
                offset,
                Math.min(offset + ATTACHMENT_CHUNK_BYTES, chunk.length),
              ),
            };
          }
        }
        sent.attachments += 1;
      }
    }

    if (options.catalogue !== undefined && want.catalogue !== undefined) {
      yield* catalogueMessages(options.catalogue, want.catalogue.wantModules);
    }

    weSaidDone = true;
    yield { type: MESSAGE_TYPE.done };
  }

  /** The catalogue's statements, packed by size, then each module the peer asked for and is here. */
  async function* catalogueMessages(
    port: CataloguePort,
    wantModules: readonly string[],
  ): AsyncIterable<Message> {
    let items: unknown[] = [];
    let bytes = 0;
    for (const item of await port.statements()) {
      const size = new TextEncoder().encode(JSON.stringify(item) ?? '').length;
      if (size === 0 || size > STATEMENT_MAX_BYTES) continue;
      if (
        items.length === MAX_STATEMENTS ||
        (items.length > 0 && bytes + size > STATEMENTS_MESSAGE_BYTES)
      ) {
        catalogue.statementsSent += items.length;
        yield { type: MESSAGE_TYPE.statements, body: { items } };
        items = [];
        bytes = 0;
      }
      items.push(item);
      bytes += size;
    }
    if (items.length > 0) {
      catalogue.statementsSent += items.length;
      yield { type: MESSAGE_TYPE.statements, body: { items } };
    }

    for (const sha256 of new Set(wantModules)) {
      const module = await port.readModule(sha256);
      if (module === null || module.length === 0 || module.length > MODULE_MAX_BYTES) continue;
      if (bytesToHex(sha256Digest(module)) !== sha256) continue;
      yield { type: MESSAGE_TYPE.module, body: { sha256, byteSize: module.length } };
      for (let offset = 0; offset < module.length; offset += ATTACHMENT_CHUNK_BYTES) {
        yield {
          type: MESSAGE_TYPE.chunk,
          bytes: module.subarray(offset, Math.min(offset + ATTACHMENT_CHUNK_BYTES, module.length)),
        };
      }
      catalogue.modulesSent += 1;
    }
  }

  async function send(): Promise<void> {
    for await (const frame of sealMessages(keys.send, nonceBase, keys.transcript, outgoing())) {
      sent.bytes += frame.length;
      await stream.send(frame);
    }
    // See `transport.ts`. The container's reader ends by checking that nothing follows the
    // final chunk, and only a half-close can answer that. Without this line both phones sit
    // holding the line, each having said everything it had to say.
    await stream.finish();
  }

  /**
   * An attachment whose bytes this store already holds under another attachment, filed under
   * its own id. Through `putAttachment`, so the digest is checked again and an id already held
   * is the no-op the store's contract makes it.
   */
  async function linkHeld(meta: AttachmentBody): Promise<boolean> {
    if (!(await options.store.hasAttachment(meta.sha256))) return false;
    return options.store.putAttachment(meta, options.store.readAttachment(meta.sha256));
  }

  /**
   * An attachment or a module being assembled. Nothing is committed until the digest matches. A
   * module nobody asked for is still read to its end, so the chunks after it are not taken for
   * something else, and then dropped.
   *
   * *2026-10-30 (ADR-03 rule 7, PLAN M26-3):* **an attachment is streamed, never assembled.** Its
   * chunks go to the store as they arrive, through a channel that holds one chunk and makes the
   * receive loop wait until the store has taken it, so a 20 MB photograph never sits here whole.
   * The store checks the digest at the end and keeps nothing on a mismatch; a session that ends
   * part way fails the channel, and the store drops what it had. A module (a plugin, bounded by
   * the catalogue) is still assembled.
   */
  let pending:
    | {
        kind: 'attachment';
        meta: AttachmentBody;
        channel: ChunkChannel;
        put: Promise<boolean>;
        length: number;
      }
    | { kind: 'module'; sha256: string; byteSize: number; parts: Uint8Array[]; length: number }
    | null = null;

  /** Every byte of an attachment is here: the store checks them against its name. */
  async function commitPending(whole: Extract<typeof pending, { kind: 'attachment' }>) {
    pending = null;
    whole.channel.end();
    if (await whole.put) {
      received.attachments += 1;
      committed.add(whole.meta.sha256);
    } else received.rejected += 1;
  }

  /** Ends an attachment that will get no more bytes, so its store call settles and keeps nothing. */
  async function abandonPending(why: string): Promise<void> {
    if (pending?.kind !== 'attachment') return;
    const { channel, put } = pending;
    pending = null;
    channel.fail(new Error(why));
    await put;
  }

  async function receive(): Promise<void> {
    try {
      await receiveMessages();
    } finally {
      await abandonPending('the session ended part way through a file');
    }
  }

  // Each log's count is taken once: the first is before any of its rows arrive.
  const counted = new Set<string>();

  async function receiveMessages(): Promise<void> {
    for await (const message of openMessages(
      keys.receive,
      peer.half.nonceBase,
      keys.transcript,
      reader.rest(),
    )) {
      firstMessageMs ??= now() - started;

      switch (message.type) {
        case MESSAGE_TYPE.cursors:
          peerHave = message.body.have;
          peerRelayOffer = message.body.relayOffer ?? null;
          peerCursors.resolve({
            have: message.body.have,
            wantAttachments: message.body.wantAttachments,
            haveAttachments: message.body.haveAttachments,
            ...(message.body.catalogue === undefined ? {} : { catalogue: message.body.catalogue }),
            ...(message.body.payloadVersions === undefined
              ? {}
              : { payloadVersions: message.body.payloadVersions }),
          });
          break;

        case MESSAGE_TYPE.batch: {
          if (message.body.view !== undefined) peerView = message.body.view;
          const { deviceId: log, after: last, before } = message.body;
          if (before !== undefined && last !== null && !counted.has(log)) {
            counted.add(log);
            const held = await options.store.countRows(
              (row) => row.deviceId === log && row.id <= last,
            );
            if (held < before) behind.set(log, before - held);
          }
          received.rows += message.body.rows.length;
          // Row by row, and a row that does not parse costs one row. See `batchBodySchema`.
          const rows: SyncEntry[] = [];
          const entries = message.body.entries ?? [];
          if (entries.length > 0 && options.takeEntries !== undefined)
            await options.takeEntries(entries);
          for (const row of message.body.rows) {
            const parsed = syncEntrySchema.safeParse(row);
            if (!parsed.success) received.rejected += 1;
            // Parsed is not the same as admitted: see `SessionOptions.admit`.
            else if (!options.admit(parsed.data, entries)) received.rejected += 1;
            else rows.push(parsed.data);
          }
          const result = await options.store.applyRows(rows);
          received.inserted += result.inserted;
          received.skipped += result.skipped;

          // A revocation is an ordinary row that happens to mean something. It is applied after
          // it has landed, **on every delivery**, not only the one that first inserted it
          // (2026-10-16, the review of PR #121): a session that died between the two left the
          // row stored and the removal undone, and acting only on new rows meant it stayed
          // undone. Applying it again removes nothing the first application removed, because a
          // revocation covers only rows written before it (`applyRevocation`).
          const revocations = rows.filter((row) => row.kind === 'revoke' && honours(row));
          if (revocations.length > 0) {
            const report = await honourRevocations(options.store, revocations, {
              holderDeviceId: options.identity.deviceId,
              ...(options.honoured === undefined
                ? {}
                : { honoured: await options.honoured.held() }),
            });
            await options.honoured?.keep(report.honoured);
            received.revoked += report.removed;
          }
          break;
        }

        case MESSAGE_TYPE.attachment: {
          const meta = message.body;
          // No bytes follow for a digest this side said it holds, or already took this session:
          // the attachment is a second name for bytes that are here (see the send loop).
          await abandonPending('another attachment began before this one ended');
          if (advertised.has(meta.sha256) || committed.has(meta.sha256)) {
            pending = null;
            const ok = await linkHeld(meta);
            if (ok) received.attachments += 1;
            else received.rejected += 1;
            break;
          }
          // An unfinished one is abandoned rather than committed short: its digest is its
          // name, and the next session will simply not see it in `haveAttachments`.
          const channel = createChunkChannel();
          const put = options.store.putAttachment(meta, channel.chunks).catch(() => false);
          // A store that answers without reading (an id it already holds) frees the channel.
          void put.finally(() => channel.close());
          pending = { kind: 'attachment', meta, channel, put, length: 0 };
          // An empty file has no bytes to wait for.
          if (meta.byteSize === 0) await commitPending(pending);
          break;
        }

        case MESSAGE_TYPE.statements:
          // Unread here and believed only by the app's catalogue; a side that never said it speaks
          // the catalogue was not offered any, and takes none.
          if (options.catalogue !== undefined)
            catalogue.statementsKept += await options.catalogue.takeStatements(message.body.items);
          break;

        case MESSAGE_TYPE.module:
          await abandonPending('a module began before the attachment ended');
          pending = {
            kind: 'module',
            sha256: message.body.sha256,
            byteSize: message.body.byteSize,
            parts: [],
            length: 0,
          };
          break;

        case MESSAGE_TYPE.chunk: {
          if (pending === null) throw new ProtocolError('attachment bytes with no attachment');
          received.bytes += message.bytes.length;
          pending.length += message.bytes.length;
          if (pending.kind === 'module') {
            pending.parts.push(message.bytes);
            if (pending.length < pending.byteSize) break;
            const bytes = concatBytes(pending.parts);
            const asked = wanted.has(pending.sha256) && options.catalogue !== undefined;
            if (
              asked &&
              bytes.length === pending.byteSize &&
              bytesToHex(sha256Digest(bytes)) === pending.sha256 &&
              (await options.catalogue!.putModule(pending.sha256, bytes))
            ) {
              catalogue.modulesKept += 1;
              wanted.delete(pending.sha256);
            }
            pending = null;
            break;
          }
          // Waits until the store took the chunk: the backpressure that keeps one file out of
          // memory reaches the transport from here.
          await pending.channel.push(message.bytes);
          if (pending.length >= pending.meta.byteSize) await commitPending(pending);
          break;
        }

        case MESSAGE_TYPE.done:
          peerSaidDone = true;
          break;
      }
    }
  }

  // The send pump waits on the peer's cursors, which only the receive pump can deliver. When
  // receiving stops for any reason (the peer hung up, or went quiet past `idleMs`) the send pump
  // is released there and then; releasing it only after both settled was a deadlock whenever the
  // peer stopped before sending its cursors (sitting 4, 2026-10-08). A no-op once they arrived.
  const [sendOutcome, receiveOutcome] = await Promise.allSettled([
    send(),
    receive().finally(() =>
      peerCursors.reject(new PeerStreamError('the session ended before the peer sent its cursors')),
    ),
  ]);

  // A send that is still blocked on cursors the peer never sent has to be released, or the
  // session would hold the process open waiting for a phone that has already hung up.
  peerCursors.reject(new PeerStreamError('the session ended before the peer sent its cursors'));

  for (const outcome of [receiveOutcome, sendOutcome]) {
    if (outcome.status === 'rejected') {
      const error: unknown = outcome.reason;
      const name = error instanceof Error ? error.name : 'Error';
      // A protocol or crypto failure is not a dropped call and must not be reported as one.
      if (error instanceof ProtocolError || name === 'DecryptionError') throw error;
      reason ??= name;
    }
  }

  try {
    await stream.close();
  } catch {
    // Closing a stream that is already gone is the normal ending of an interrupted session.
  }

  const complete = peerSaidDone && weSaidDone && reason === undefined;

  return {
    status: complete ? 'complete' : 'interrupted',
    peerIdentityKey: peer.half.identityKey,
    path: stream.path(),
    reach: reachOf(stream),
    sent,
    received,
    catalogue,
    cursors: await options.store.cursors(),
    peerHave,
    sentThrough: complete
      ? [...readThrough].map(([deviceId, lastUlid]) => ({ deviceId, lastUlid }))
      : [],
    behind: [...behind].map(([deviceId, rows]) => ({ deviceId, rows })),
    tooLarge,
    peerView,
    peerRelayOffer,
    timings: { handshakeMs, firstMessageMs, totalMs: now() - started },
    ...(complete ? {} : { reason: reason ?? 'the peer stopped before saying it was done' }),
  };
}

/** Exported for the harness: the container's chunk size, which bounds a send's memory. */
export const SESSION_CHUNK_BYTES = STREAM_CHUNK_BYTES;

/**
 * One file's bytes on their way to a store, one chunk at a time (PLAN M26-3). `push` resolves
 * when the store has taken the chunk, so the receiver reads the next message only then and holds
 * at most one chunk besides the one being written. `end` says the bytes are complete, `fail`
 * that they never will be, and `close` that the store stopped reading, after which a push is
 * dropped at once.
 */
interface ChunkChannel {
  readonly chunks: AsyncIterable<Uint8Array>;
  push(chunk: Uint8Array): Promise<void>;
  end(): void;
  fail(error: Error): void;
  close(): void;
}

function createChunkChannel(): ChunkChannel {
  let held: Uint8Array | null = null;
  let ended = false;
  let failure: Error | null = null;
  let closed = false;
  let wakeReader: (() => void) | null = null;
  let wakeWriter: (() => void) | null = null;
  const reader = () => {
    const wake = wakeReader;
    wakeReader = null;
    wake?.();
  };
  const writer = () => {
    const wake = wakeWriter;
    wakeWriter = null;
    wake?.();
  };
  const close = () => {
    closed = true;
    held = null;
    writer();
  };
  return {
    chunks: (async function* () {
      try {
        for (;;) {
          if (held !== null) {
            const chunk = held;
            held = null;
            writer();
            yield chunk;
            continue;
          }
          if (failure !== null) throw failure;
          if (ended) return;
          await new Promise<void>((resolve) => {
            wakeReader = resolve;
          });
        }
      } finally {
        close();
      }
    })(),
    push(chunk) {
      if (closed || ended) return Promise.resolve();
      held = chunk;
      reader();
      return new Promise<void>((resolve) => {
        if (closed || held === null) resolve();
        else wakeWriter = resolve;
      });
    },
    end() {
      ended = true;
      reader();
    },
    fail(error) {
      failure = error;
      ended = true;
      reader();
    },
    close,
  };
}

/** The lower of the peer's cursor and this side's own for one log; null is before every row. */
function lowerCursor(
  peers: string | null,
  own: ReadonlyMap<string, string | null> | undefined,
  deviceId: string,
): string | null {
  if (own === undefined || !own.has(deviceId)) return peers;
  const mine = own.get(deviceId) ?? null;
  if (peers === null || mine === null) return null;
  return mine < peers ? mine : peers;
}

function reachOf(stream: PeerStream): PeerReach | null {
  try {
    return stream.reach?.() ?? null;
  } catch {
    return null;
  }
}
