import { type RowView } from './deps.js';
import { type SignedBridgeEntry } from './bridge-directory.js';
import { type BridgeRowRefusal } from './bridge-rows.js';
import type { SyncEntry } from './messages.js';
/**
 * Lab results through the patient (ADR-15 §4, ADR-16 §5 and ADR-22 §3 as amended 2026-11-02, the
 * demo build's call 3): *"lab to patient to clinic. lab can be in a different country during a
 * travel. all connections flow through the patient."* No lab connects to a clinic. A lab's
 * `bridge:import` lands on the patient's phone, and the phone forwards it to a clinic it shares lab
 * results with, and to nothing else.
 *
 * **The phone's half is a route** ([`labForwardRoute`]), wrapped around the clinic's grant view as
 * the clinic's reply route is. It passes a row of a kind whose registry answer is `paired_clinic`
 * (`relayOf`; only `bridge:import` has it) when four things hold:
 *
 * 1. the row is an import of a shape the caller names (the health modality's lab analyte);
 * 2. it verifies now against a bridge the patient paired with whose entry still holds, so a bridge
 *    whose entry is revoked or lapsed is not forwarded from, and a row that would not land on the
 *    phone today is not forwarded;
 * 3. the grant carries what the import stands for: a row of the caller's kind (`lab_result`) of
 *    the same date would pass the inner view, so a grant that ended, a period that excludes the
 *    date, or kinds that leave out lab results each send nothing;
 * 4. it goes **whole**: the very row, both signatures untouched, with the bridge's signed directory
 *    entry as its companion (`RowView.companion`), so the clinic checks who wrote it.
 *
 * Any other row is the inner view's. A caregiver's view is never wrapped in this route, and a
 * bridged row reaches no grant view on its own (`travelsUnderGrant` is false for every `bridge:`
 * kind), so no caregiver, family member or second bridge ever receives one.
 *
 * **The clinic's half is a check** ([`checkForwardedImport`]): it trusts nothing the phone says,
 * only the directory keys it ships. The entry beside the row must verify now, name the row's
 * bridge, permit the kind, and the row must verify against it and be of a forwarded shape.
 */
/** What the route needs from the app. */
export interface LabForwardOptions {
    /** The patient's identity key, lowercase hex: the patient each row must be for. */
    readonly patient: string;
    /** The bridges the patient paired with, as their signed directory entries. */
    readonly entries: readonly SignedBridgeEntry[];
    /** The directory keys the app trusts. */
    readonly trusted: readonly string[];
    /** The import shapes that are forwarded (the health modality's `lab_analyte`). */
    readonly shapes: readonly string[];
    /** The kind the grant must carry for a forwarded import of the same date (`lab_result`). */
    readonly carries: string;
    /** Now, epoch milliseconds. */
    readonly now: number;
}
/**
 * The clinic's grant view with the forwarding route around it (the module note). `inner` is the
 * view the clinic's grant produced; null when the grant has ended, in which case nothing is
 * forwarded either.
 */
export declare function labForwardRoute(inner: RowView, options: LabForwardOptions): RowView;
/** Why the clinic refused a forwarded import. */
export type ForwardRefusal = 
/** No entry beside it names the row's bridge. */
'no_entry'
/** The entry does not verify now against the directory keys the clinic ships. */
 | 'entry'
/** Not an import of a forwarded shape. */
 | 'shape' | BridgeRowRefusal;
/** What the clinic's check found. */
export type ForwardCheck = {
    readonly ok: true;
    readonly entry: SignedBridgeEntry;
} | {
    readonly ok: false;
    readonly refused: ForwardRefusal;
};
/**
 * Whether a forwarded `bridge:import` may land at the clinic: the entries are what the batch
 * carried beside it, unparsed; `patient` is the paired patient's key; `trusted` the directory keys
 * the clinic ships. The entry must verify now and name the row's bridge, and the row must verify
 * against it, be for this patient, be of a kind the entry permits and of a forwarded shape.
 */
export declare function checkForwardedImport(row: SyncEntry, entries: readonly unknown[], options: Pick<LabForwardOptions, 'patient' | 'trusted' | 'shapes' | 'now'>): ForwardCheck;
