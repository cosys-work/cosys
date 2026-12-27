import { grantPayloadSchema, type GrantPayload, type RowView, type ViewContext } from './deps.js';
import type { DeviceIdentity } from './identity.js';
import type { SyncEntry } from './messages.js';
/**
 * The share act (ADR-16 §3).
 *
 * A share is something a patient *does*, with a scope, and never something that happens because
 * two devices are paired — ADR-15 §3 is explicit that there is no ambient replication. So a
 * grant names the peer, the view, the period, the kinds and whether attachments travel, and it
 * is a row on the patient's own log rather than a setting: it versions like everything else, it
 * is in the `.tappbak`, and "what am I sharing, with whom" is a query a month later rather than
 * a screen that happens to be showing the truth.
 *
 * Narrowing a grant is a new grant. Ending one is a revocation (`revocation.ts`), which the
 * patient chooses the shape of.
 */
/**
 * The grant's shape is not this package's (ADR-15 §4, 2026-09-21).
 *
 * `GRANT_VIEWS` and `grantPayloadSchema` used to be declared here, which meant a row validated
 * on the wire and the same row validated before it reached `entries` were two objects kept in
 * step by hand. They are one object now, which this package borrows through `deps.ts` like it
 * borrows the cipher: since 2026-10-22 the substrate's (`@cosys/record/schema/sharing`), whose
 * `view` is any view a loaded modality registered. The list of views is the modality's
 * (`@tapp/record`'s `GRANT_VIEWS`). What stays here is the *act* — making a grant, folding the
 * log, resolving the view.
 */
export { grantPayloadSchema };
export type { GrantPayload };
/**
 * Writes a grant row on this device's log, timestamped `now` (epoch milliseconds). The payload is
 * parsed against `grantPayloadSchema` first, so a grant that does not parse throws rather than
 * being written.
 */
export declare function createGrant(identity: DeviceIdentity, payload: GrantPayload, now?: number): SyncEntry;
/**
 * The view a grant produces, which is what the session sends through: rows outside the grant's
 * kinds or period are not sent, control rows never are, and what remains is projected by the
 * grant's view (and any `alsoViews`). A correction that will not travel is replaced by the
 * retraction it owes the peer. Throws `RangeError` when a view is not registered or the views
 * overlap, and a view that needs something from `context` throws when it is missing.
 */
export declare function grantView(grant: GrantPayload, context?: ViewContext): RowView;
/**
 * What a peer is currently entitled to, from the patient's own log.
 *
 * Three states rather than two, because a share that has ended is not the same as a share that
 * never existed: an ended one still owes the peer one last thing, which is the news that it
 * ended (§1, founder call of 2026-09-18 — *tell them, but do not alert them*).
 *
 * Later grants win, and a revocation covering this peer ends the story — so the answer is a fold
 * over the log rather than a field somebody has to remember to clear.
 */
export type GrantState = {
    readonly status: 'active';
    readonly grant: GrantPayload;
} | {
    readonly status: 'revoked';
    readonly revocationIds: readonly string[];
} | {
    readonly status: 'none';
};
/**
 * Folds the log into where the share with `peerKey` (bytes or lowercase hex) stands: the latest
 * grant naming that peer, ended by any later revocation that names that peer or nobody. Always
 * `none` when `authors` is false. Throws when a grant or revocation row's payload is not JSON.
 */
export declare function resolveGrantState(rows: Iterable<SyncEntry>, peerKey: Uint8Array | string, 
/**
 * Whether these rows are **this account's own acts** (ADR-15 §4, ADR-18 §1, §7).
 *
 * **A boolean rather than a list of device ids, and `SessionOptions.authors` already said
 * why.** *"An account is a database, so every log inside one is the same person's: on a
 * `mine` account they are the patient's own, including logs restored from an older phone
 * under a different `device_id` — which a list of ids would have broken, because ADR-15 §4
 * explicitly covers the restored phone. On a `held` account none of them are."*
 *
 * This parameter was a list of device ids for about an hour on 2026-09-22, which is exactly
 * the defect that comment warns against: a patient who replaced her phone and restored her
 * `.tappbak` has grant rows under the old id, and a list containing only the new one would
 * have folded them away and reported every one of her shares as never having happened. That
 * is worse than the bug it was added to fix.
 *
 * **Required, with no default**, for the same reason `authors` is: `true` by default is the
 * behaviour being replaced waiting for somebody to forget, and `false` by default is a
 * patient whose sharing silently disappeared.
 *
 * What it is for: a **held** account has granted nothing, because it authors nothing (§7).
 * Fold its rows — a patient's archive restored into it under §1.4 contains grant rows — and
 * this would answer "active" for a share this install cannot have made. Wrong on a
 * relationship screen, and worse anywhere it drives sending, since `viewForState` would hand
 * back a live view for a record this install only holds.
 */
authors: boolean): GrantState;
/** The grant in force, or null once it has ended. */
export declare function resolveGrant(rows: Iterable<SyncEntry>, peerKey: Uint8Array | string, authors: boolean): GrantPayload | null;
/**
 * The view to sync a peer under, given where the relationship stands.
 *
 * **A revoked grant still has a view**, and it carries exactly one thing: the revocation itself.
 * The founder's decision of 2026-09-18 is that a peer is told when sharing stops — a caretaker
 * who quietly stops receiving readings would otherwise be left wondering whether the patient is
 * unwell, which is a worse silence than the one it saves.
 *
 * **Told, not alerted.** The revocation arrives as a row and the receiving app shows it where
 * the relationship is shown; it never raises a notification and never interrupts. ADR-09 §B
 * governs that on the receiving side: there are no loss states in this app, nothing is
 * "stopped" at somebody in a banner, and a family member is not pinged to be told that a
 * patient has changed their mind about their own data.
 *
 * Once the peer's cursor has passed the revocation, there is nothing further to send and later
 * sessions send nothing — the farewell happens once, without anything tracking that it did.
 */
export declare function viewForState(state: GrantState, context?: ViewContext): RowView | null;
