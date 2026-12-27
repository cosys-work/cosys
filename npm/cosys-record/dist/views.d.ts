/**
 * The views a grant may name, and how each is made (2026-10-22; the Cat Pub handoff's package
 * layout, "projection" in the substrate, the audiences the modality's).
 *
 * A view is what one peer is allowed to be told about a row, applied before anything is sealed
 * (ADR-14 §2): the row itself, a narrower row made from it, or nothing. Which views exist is not
 * the substrate's to decide, any more than which kinds do. A glucose band is the health
 * modality's, so the health modality registers it here with the kinds it reads and writes, and
 * `@cosys/peer`'s grants ask this registry by name. Until 2026-10-22 the projections were code in
 * the peer package and the grant's views an enum it imported from the health package; that import
 * is what this file ends.
 *
 * The substrate registers one view of its own, `full`, which passes every row through: it is
 * motivated by every modality, and it is the only one with no kind to read.
 *
 * @module
 */
import type { SyncEntry } from './row.js';
/** A view, made: what a peer is allowed to be told, row by row. */
export interface RowView {
    /** The name a grant uses for this view. */
    readonly name: string;
    /** The row as this peer may see it, or null to send nothing. */
    project(row: SyncEntry): SyncEntry | null;
    /** Whether attachments travel with the rows it passes (a grant can still say no). */
    readonly attachments: boolean;
    /**
     * Whether the files of this one row travel, when the view has an answer for it (founder,
     * 2026-10-22, ADR-24 §4 item 1; built 2026-10-30, PLAN M26-2). `undefined`, or no function at
     * all, keeps the per-view rule above, so every view that answers nothing is unchanged. Asked
     * only of a row the view passes as itself (`projectsItself`).
     */
    rowAttachments?(row: SyncEntry): boolean | undefined;
    /**
     * What goes beside a row this view passes, when it needs a statement to be checked (ADR-15 §4 as
     * amended 2026-11-02): a lab's forwarded `bridge:import` goes with the bridge's signed directory
     * entry, so the clinic checks who wrote it rather than trusting the phone. `undefined` for a
     * row with nothing beside it, which is every row of every view but that route. The batch
     * carries each distinct companion once (`companionsOf`).
     */
    companion?(row: SyncEntry): unknown;
}
/** The distinct companions `view` puts beside `rows`, in the order they first appear. */
export declare function companionsOf(view: RowView, rows: readonly SyncEntry[]): unknown[];
/** Whether the files of `row`, which `view` passes as itself, travel with it. */
export declare function attachmentsTravel(view: RowView, row: SyncEntry): boolean;
/** Whether `view` sends `row` as it is, rather than a projection of it or nothing. */
export declare function projectsItself(view: RowView, row: SyncEntry): boolean;
/** Every row, as it is. */
export declare const FULL_VIEW: RowView;
/**
 * What the app hands a view when it makes one, such as the band a reading is placed against.
 * Empty here: each modality adds the members its views read, by declaration merging
 * (`@tapp/record`'s `views.ts`), so the substrate never names them and an app passing the wrong
 * shape is still a type error.
 */
export interface ViewContext {
}
/** What a modality says about each view it owns. */
export interface ViewSpec {
    /**
     * The kind it reads, or `*` for every kind. Two views on one grant may not read the same kind,
     * because a row would then have two answers to "what does this peer see".
     */
    readonly reads: string;
    /** The kind it writes, or null when it passes rows through as they are. */
    readonly writes: string | null;
    /** Makes the view for one grant. Throws when the context lacks what the view needs. */
    make(context: ViewContext): RowView;
}
/**
 * Adds a modality's views. Called once, at import time, by the module that defines them, after
 * the kinds they read and write are registered. The same view registered again by the same
 * modality reading and writing the same kinds is a no-op, as for kinds; a view another modality
 * owns, or one that reads or writes a kind nobody registered, is an error.
 */
export declare function registerViews(modality: string, views: Readonly<Record<string, ViewSpec>>): void;
/** Whether some loaded modality, or the substrate, registered `view`. */
export declare function isView(view: string): boolean;
/** The view registered as `view`, or `undefined`. */
export declare function viewSpec(view: string): ViewSpec | undefined;
/** Whether `kind` is one a registered view writes: a projection, rather than a record. */
export declare function isViewKind(kind: string): boolean;
/**
 * The kinds a row on a receiving device may be scoped by: its own, and the one it was made from.
 *
 * A patient revoking a share says *"stop sharing my glucose readings"*, and on a band peer the
 * rows are `view:glucose_band`. A revocation scoped by kind matched only the literal string until
 * 2026-09-21, so the narrowest views were the ones it silently missed. A view that writes a kind
 * other than the one it reads was made from that one; a view that passes its own kind through
 * (the plan, which is not a row in `entries` at all) was made from nothing a patient could name.
 */
export declare function scopeKindsOf(kind: string): readonly string[];
/** Every registered view with its owner and kinds, sorted by name. */
export declare function registeredViews(): readonly {
    readonly view: string;
    readonly modality: string;
    readonly reads: string;
    readonly writes: string | null;
}[];
