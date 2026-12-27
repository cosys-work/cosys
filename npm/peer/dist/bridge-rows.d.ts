import { type BridgeActor, type BridgeBodyInput, type BridgeKind, type BridgePayload } from './deps.js';
import type { SyncEntry } from './messages.js';
/** An instance's signing seed: HKDF over the bridge seed, salted by purpose, labelled by instance. */
export declare function bridgeInstanceSeed(bridgeSeed: Uint8Array, instance: string): Uint8Array;
/** The keys `signBridgeRow` signs with: the bridge's seed and the running instance's label. */
export interface BridgeSigner {
    /** The bridge's Ed25519 seed: the identity its directory entry names. */
    readonly bridgeSeed: Uint8Array;
    /** Which running copy this is (`estate-1`, a clinic node's label). Configuration. */
    readonly instance: string;
}
/** The row columns a bridge chooses for a row it writes; the rest are fixed. */
export interface BridgeRowHeader<K extends BridgeKind> {
    /** The row's id. Covered by both signatures. */
    readonly id: string;
    /** The `bridge:` kind of the row, which picks the body's schema. Covered by both signatures. */
    readonly kind: K;
    /** The device id the row is written under. Covered by both signatures. */
    readonly deviceId: string;
    /** When the recorded thing happened, ISO 8601. Covered by both signatures. */
    readonly occurredAt: string;
    /** When the row was written, ISO 8601. Not covered by the signatures. */
    readonly recordedAt: string;
}
/** The fixed columns every bridged row has: nothing the signature does not cover acts on the record. */
declare const FIXED: {
    readonly source: "system";
    readonly supersedesId: null;
    readonly targetId: null;
    readonly glucoseMgdl: null;
    readonly aiModelId: null;
    readonly aiSuggestion: null;
};
/**
 * Writes a signed `bridge:` row for `patient` (that patient's identity key, lowercase hex): the
 * body is parsed against its kind's schema first, then signed by the instance key and the bridge
 * key over the same message. Throws when the body does not parse.
 */
export declare function signBridgeRow<K extends BridgeKind>(header: BridgeRowHeader<K>, patient: string, input: BridgeBodyInput<K>, signer: BridgeSigner): SyncEntry;
/**
 * Why `verifyBridgeRow` refused a row: not a `bridge:` kind, a payload or fixed column that does
 * not match, a bridge or kind not paired, a row for another patient, or a signature (the bridge's
 * or the instance's) that does not verify.
 */
export type BridgeRowRefusal = 'not_bridge' | 'shape'
/** Signed by a key this patient did not pair with as a bridge. */
 | 'not_paired'
/** A kind the bridge's directory entry does not permit it to write (PLAN M19-3). */
 | 'not_permitted' | 'other_patient' | 'signature';
/**
 * The payload of a `bridge:` row this phone may write, or why not. `paired` maps each bridge key
 * the patient paired with to the kinds its directory entry permits; `patient` is this phone's own
 * identity key. The columns the signature does not cover must be the fixed ones `signBridgeRow`
 * writes, as for a clinic's row (`clinic-rows.ts`, 2026-10-16): a `target_id` would delete one of
 * the patient's own rows.
 */
export declare function verifyBridgeRow(row: Pick<SyncEntry, 'id' | 'kind' | 'deviceId' | 'occurredAt' | 'payload'> & Partial<Pick<SyncEntry, keyof typeof FIXED>>, paired: ReadonlyMap<string, ReadonlySet<string>>, patient: string): {
    readonly payload: BridgePayload;
} | {
    readonly refused: BridgeRowRefusal;
};
/**
 * A bridge's answer to an erasure request (ADR-17 §4; PLAN M19-5), checked against the request it
 * claims to answer, or null: signed by the bridge the request was addressed to, for the patient
 * who asked, naming the request by its row and its digest. A receipt that fails any of those is
 * not an answer to this request, whatever it says, as for a clinic's (`readErasureReceipt`).
 */
export declare function readBridgeReceipt(receipt: SyncEntry, request: SyncEntry): BridgePayload<'bridge:receipt'> | null;
export type { BridgeActor };
