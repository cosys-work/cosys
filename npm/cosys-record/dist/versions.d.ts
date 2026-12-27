/**
 * **Payload evolution as lenses on a version graph** (ADR-02 §4 as amended 2026-11-04 and
 * 2026-11-28; ADR-37 §12 as amended 2026-11-28, rules L2 and L3; PLAN M30-5, M64-1). A kind's
 * payload carries a version in `v`, and a payload with none is version 1. A version change ships as
 * a lens: an **upgrade** (total) and a **downgrade** back, and what the downgrade loses is named. A
 * lossless lens passes both round trips; a lossy one says so and may carry a `restore`, which takes
 * a payload written at the older version over a row of the newer one and brings back what the
 * older writer could not see (GetPut and PutGet, Foster et al. 2007). The laws are property tests
 * (`@cosys/record/testing/lens-laws`).
 *
 * The versions of a kind form a **graph** (L3, call S2): nodes are versions and each lens is an
 * edge between two. `registerMigration` is the edge from `to - 1` to `to`, as it always was;
 * `registerLens` adds any other. A payload goes from one version to another along the shortest
 * route, and any two routes between the same versions must give the same payload, which
 * `lenses:check` holds the registered graph to.
 *
 * The sender applies the downgrades as a view for a peer on an older version (`@cosys/peer`'s
 * `downgradeView`), so a field ships before every phone has updated, and no column changes:
 * `entries` is never rebuilt. A row whose payload a signature covers is never brought down (L1).
 *
 * A peer says which versions it reads when it opens a session (`payloadVersions` in its cursors);
 * a peer that does not say, or is reached only through the mailbox, reads version 1.
 *
 * @module
 */
/** A payload as JSON: an object, before its kind's schema reads it. */
export type Payload = Readonly<Record<string, unknown>>;
/** What a lens carries besides its two versions: the definition of *lens* in ADR-37 §12, L2. */
interface LensBody {
    readonly kind: string;
    /** From the lower end's version to the upper's: total, it accepts every payload of the lower. */
    upgrade(older: Payload): Payload;
    /** From the upper end's version to the lower's. */
    downgrade(newer: Payload): Payload;
    /**
     * For a lossy lens: a payload `written` at the lower version, superseding `over` at the upper,
     * brought to the upper version with what the lower writer could not see taken from `over`.
     * `restore(downgrade(n), n)` is `n` (GetPut) and `downgrade(restore(o, n))` is `o` (PutGet).
     */
    restore?(written: Payload, over: Payload): Payload;
    /** The fields a downgrade drops, in words a reviewer can check against `downgrade`. */
    readonly loses: readonly string[];
}
/** One step of a kind's evolution, from version `to - 1` to `to`. */
export interface MigrationPair extends LensBody {
    /** The version this pair arrives at; the version it leaves is one less. */
    readonly to: number;
}
/** An edge of a kind's version graph: a lens between version `from` and version `to`. */
export interface LensEdge extends LensBody {
    readonly from: number;
    readonly to: number;
}
/** A lens is lossless when its downgrade loses nothing; a lossless lens passes both round trips. */
export declare function isLossless(lens: LensBody): boolean;
/**
 * Adds an edge to a kind's version graph. The two ends differ, and a second lens between the same
 * two versions is refused unless it is the same one, registered again by a second import.
 */
export declare function registerLens(edge: LensEdge): void;
/** Registers a kind's next pair; pairs arrive in order, starting at version 2. */
export declare function registerMigration(pair: MigrationPair): void;
/** The newest version a kind's payloads come in, 1 for a kind that has never changed. */
export declare function currentVersion(kind: string): number;
/** Every kind that has changed, with its newest version: what a peer says it reads. */
export declare function readVersions(): Readonly<Record<string, number>>;
/** Every kind's edges, for the laws and `lenses:check`. */
export declare function lensGraph(): ReadonlyMap<string, readonly LensEdge[]>;
/** A payload's version: its `v`, or 1. */
export declare function versionOf(payload: Payload): number;
/** One step along a route: an edge, crossed upward (`from` to `to`) or back. */
export interface RouteStep {
    readonly edge: LensEdge;
    readonly forward: boolean;
}
/** The payload `step` gives `payload`. */
export declare function applyStep(step: RouteStep, payload: Payload): Payload;
/**
 * The shortest route between two versions of a kind, in steps, or `null` when none joins them.
 * Among routes of one length the first found in registration order is taken, so the route is the
 * same on every device that registered the same lenses.
 */
export declare function routeBetween(kind: string, from: number, to: number): readonly RouteStep[] | null;
/** `payload` brought along `route`. */
export declare function alongRoute(route: readonly RouteStep[], payload: Payload): Payload;
/** `payload` brought up to its kind's newest version, or left as it is when no route reaches it. */
export declare function upgradeToCurrent(kind: string, payload: Payload): Payload;
/**
 * `payload` brought down to `version`, or `null` when the kind has no route to get there (a
 * version newer than this build knows of). A payload already at or below `version` is left alone.
 */
export declare function downgradeTo(kind: string, payload: Payload, version: number): Payload | null;
export {};
