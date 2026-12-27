import { type DerivedAnswer, type ErasureHeldPayload, type ErasureHolder, type ErasureReceiptPayload, type ErasureRequestPayload, type KeptRecord, type RevocationScope, type RowView } from './deps.js';
import type { DeviceIdentity } from './identity.js';
import type { SyncEntry } from './messages.js';
import type { PeerStore } from './store.js';
/** §6: a holder honours a request within seven days, or on its next start if it was offline. */
export declare const ERASURE_ANSWER_DAYS = 7;
/**
 * The patient's request, as a row on their own log, signed by their identity.
 *
 * **No reason field, and no free text** (§3). A patient does not owe anyone an explanation for
 * asking for their own record back, and a reason field is a field that ends up in a log.
 */
export declare function createErasureRequest(identity: DeviceIdentity, request: {
    readonly peer: string;
    readonly scope: RevocationScope;
}, now?: number): SyncEntry;
/**
 * A request, read and verified, or null.
 *
 * Null for anything that is not an `erasure_request`, does not parse, or was not signed by the
 * key it names as its requester — which covers a request somebody edited after it was signed
 * and one somebody wrote in the patient's name. Whether that requester is somebody this holder
 * should listen to is a separate question, and it is the caller's (`pendingErasures`).
 */
export declare function readErasureRequest(row: SyncEntry): ErasureRequestPayload | null;
/**
 * The request's digest, which a receipt names alongside its id (§4).
 *
 * Over the signed bytes **and** the signature, so two requests that differ in anything, down to
 * which of two valid signatures they carry, have different digests.
 */
export declare function erasureRequestDigest(row: SyncEntry): string;
/** What a holder says about itself in every receipt it signs (§4, §5). */
export type HolderDetails = {
    readonly holder: 'install';
    readonly software: string;
    /** What was done about derived artifacts the removed rows fed (`derivedAnswers`). */
    readonly derived?: readonly DerivedAnswer[];
} | {
    readonly holder: 'archive';
    readonly software: string;
    /**
     * The operator's configured window (§5), stated in every receipt. **Mandatory**: the
     * schema refuses an archive receipt without it, because an archive with no stated
     * window is exactly the vague promise §5 was written to rule out.
     */
    readonly backups: {
        readonly retentionDays: number;
    };
    /**
     * ADR-20 §9: a clinic archive's own record, kept and named in the receipt. Absent for
     * the operator's holders, which keep nothing of a patient's.
     */
    readonly kept?: KeptRecord;
    /** What was done about derived artifacts the removed rows fed (`derivedAnswers`). */
    readonly derived?: readonly DerivedAnswer[];
};
/**
 * Honours a verified request and returns the signed receipt, which the caller stores and sends.
 *
 * **The destructive path is `applyRevocation`'s**, through the same `PeerStore.removeRows` and
 * the same scope predicate (`withinScope`), so there is one answer to "which rows does a scope
 * cover" and, in the app, one way past the append-only trigger (`withPurgeMarker`).
 *
 * **A partial answer is still an answer** (§6). The rows in scope are counted before and after,
 * so a store that removed some and failed on the rest, or a file that would not delete, turns
 * into a receipt that says what is left rather than an exception and a silence. The count is
 * taken again after the removal rather than trusted from it, because "what is left" is the
 * claim the receipt makes and is the thing to measure.
 */
export declare function honourErasure(store: PeerStore, request: SyncEntry, identity: DeviceIdentity, details: HolderDetails, now?: number): Promise<SyncEntry>;
/**
 * A receipt, read and checked against the request it claims to answer, or null.
 *
 * Checks that the holder who signed it is the holder the request was addressed to, that it is
 * for this requester, and that it names this request by id **and** by digest. A receipt that
 * fails any of those is not an answer to this request, whatever it says.
 */
export declare function readErasureReceipt(receipt: SyncEntry, request: SyncEntry): ErasureReceiptPayload | null;
/**
 * A holder's signed word that it holds a request, before it answers (ADR-17 §6 and §9 item 4 as
 * amended 2026-12-17, the founder's call "Delivered only on a desk's signed receipt"; PLAN M67-3).
 *
 * A mailbox deposit is acknowledged by the server and a session's cursor by nobody who signs, so
 * neither lets the phone say *delivered*. This row does: the desk that took the request in signs
 * it with the same key it signs its receipt with, and the phone shows *delivered* on it and on
 * nothing else. It answers nothing: the request is still owed its receipt, and `pendingErasures`
 * does not read this row.
 */
export declare function holdErasure(request: SyncEntry, identity: DeviceIdentity, now?: number): SyncEntry;
/**
 * A held statement, read and checked against the request it names, or null: the holder the
 * request was addressed to signed it, for this requester, naming this request by id and digest.
 */
export declare function readErasureHeld(row: SyncEntry, request: SyncEntry): ErasureHeldPayload | null;
/** The request a held statement names, by id, without trusting anything else in it yet. */
export declare function heldRequestId(row: SyncEntry): string | null;
/** The request a receipt says it answers, by id, without trusting anything else in it yet. */
export declare function receiptRequestId(receipt: SyncEntry): string | null;
/**
 * The requests this holder owes an answer to, oldest first.
 *
 * **A fold over what the holder holds, not over what just arrived.** A request that landed in a
 * session that died before it was honoured is still owed an answer on the next one; a request
 * re-delivered after it was answered is owed nothing, and removes nothing further. That is the
 * same pair of properties revocation asserts, got here by asking "is there a receipt" rather
 * than "was this row new".
 *
 * `trusted` is the caller's answer to *whose requests does this holder act on*. A signature
 * proves who asked; it does not make them somebody whose record this holder keeps.
 */
export declare function pendingErasures(rows: Iterable<SyncEntry>, holderKey: string, trusted: (requester: string) => boolean): readonly SyncEntry[];
/**
 * §6's states.
 *
 * `delivered` is a holder's signed word that it holds the request (`erasure_held`, PLAN M67-3),
 * and nothing else: a mailbox deposit is acknowledged by the server, never by the holder, so
 * before that row arrives the request is `waiting`, sent or not. *Not yet sent* is the app's to
 * add, from its own record of what it deposited, since only it knows. An answer outranks the
 * rest, and seven days without one is `overdue` whether a desk held it or not.
 */
export type ErasureStatus = 'waiting' | 'delivered' | 'answered' | 'overdue';
/** One erasure request on the patient's log and where it stands, as `resolveErasures` reads it. */
export interface ErasureState {
    /** The request row itself. */
    readonly request: SyncEntry;
    /** The request's parsed payload: who was asked, by whom, and when. */
    readonly asked: ErasureRequestPayload;
    /** Where the request stands. */
    readonly status: ErasureStatus;
    /** The verified answer, when there is one. */
    readonly receipt: {
        readonly row: SyncEntry;
        readonly payload: ErasureReceiptPayload;
    } | null;
    /** The earliest verified word that the holder holds it, when there is one. */
    readonly held: {
        readonly row: SyncEntry;
        readonly payload: ErasureHeldPayload;
    } | null;
}
/**
 * Every erasure request on the patient's log, with its answer if one has arrived.
 *
 * `requester` narrows to one identity's own requests, which is every request on a `mine`
 * account. **Overdue is a fact about the request, stated as one** (§6, ADR-09 §B): seven days
 * without an answer, no alarm, and the subject is the request rather than the patient.
 */
export declare function resolveErasures(rows: Iterable<SyncEntry>, options?: {
    readonly requester?: string;
    readonly now?: number;
}): readonly ErasureState[];
/**
 * A peer's view, with the erasure requests addressed to it added.
 *
 * `TRAVELS` (since 2026-10-21 `SUBSTRATE_KINDS` in `@cosys/record/kinds`) keeps both erasure
 * kinds off the grant route, and said why: *"when that ships it will want a route of its own with
 * its own decision, not this one by inheritance."* This is that route. It sends a request to the
 * one holder it names, whatever the grant's state, because §3's two cases are erasure with a live
 * share and erasure long after one ended, and a route that depended on the grant would serve
 * neither.
 *
 * `inner` is the grant's view, or null where there is none, in which case the requests are all
 * that goes.
 *
 * **And what a holder was asked to erase is never sent to it again.** `requests` is the log's
 * erasure requests, and a row that existed when one addressed to this peer was made, and falls
 * inside its scope, is dropped here even under a live grant. Without this, erasure with the
 * share still running (§3's first case) lasts only until the patient's phone re-sends from an
 * earlier cursor, and it will: `peer_cursors` is not in `.tappbak`, so a restored phone starts
 * every peer from the beginning and would hand the holder back everything it had destroyed.
 * Rows written after the request still flow, which is what "I am still their patient" means.
 */
export declare function erasureRoute(peer: string, inner: RowView | null, requests?: Iterable<SyncEntry>): RowView;
/**
 * The only thing a holder sends the requester: its own answers to that requester.
 *
 * A holder authors nothing else it may forward (ADR-15 §4, ADR-18 §7), so this is not a widening
 * of what a held account sends. It is the one row a held account writes about itself, going to
 * the one person it is about.
 */
export declare function receiptRoute(requester: string, holderDeviceId: string): RowView;
/** A retired model is retrained without the erased rows within this many days (ADR-27 call 5). */
export declare const RETRAIN_WITHIN_DAYS = 90;
/** A derived artifact as its holder keeps it: its row, its kind, and its input manifest's id list. */
export interface HeldArtifact {
    readonly row: string;
    readonly kind: string;
    readonly inputs: readonly string[];
}
/**
 * What the receipt says about derived artifacts (ADR-17 §4 as amended; PLAN M28-2): for each one an
 * erased row was an input to, a model is retired and retrained by `RETRAIN_WITHIN_DAYS` after
 * `now`, and anything else is rebuilt without the rows.
 */
export declare function derivedAnswers(artifacts: readonly HeldArtifact[], erased: readonly string[], now?: number): DerivedAnswer[];
export type { ErasureHeldPayload, ErasureHolder, ErasureReceiptPayload, ErasureRequestPayload };
