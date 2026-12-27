/**
 * How a row names the things it joins (ADR-23 §1, §2; PLAN M20-1).
 *
 * A row is a hyperedge node of the record's Levi graph, and its incidences are the typed
 * references it carries, each with a **role**. This module is the substrate's half: what an
 * incidence is, what it may point at, the roles every modality shares, and the registry a
 * modality adds its own roles to. It knows no kind. Which incidences a given kind has is the
 * modality's (`@tapp/record`'s `refsOf`, for the health and clinic rows).
 *
 * **The vocabulary is closed in two layers** (ADR-23 §2 as amended 2026-10-21, founder): the core
 * below, and the roles each modality registers at import time. The union is closed: a role no
 * loaded modality registered is refused, as an unknown kind is.
 *
 * @module
 */
import { z } from 'zod';
/** What an incidence points at. `origin` is ADR-22 §2's foreign identifier, the one `to` not ours. */
export declare const REF_KINDS: readonly ["entry", "key", "blob", "origin"];
/** One of `REF_KINDS`. */
export type RefKind = (typeof REF_KINDS)[number];
/**
 * The roles every modality shares. Each is motivated by more than one modality or by none (the
 * handoff's substrate rule):
 *
 * - `supersedes`, `retracts`, `attachment`: what every row may have, from its own columns.
 * - `origin`: a bridged row's foreign identifier (ADR-22 §2).
 * - `subject`, `signer`: what an assertion or a signed act is about, and who signed it (§5).
 * - `peer`, `holder`, `operator`: the units a share, an erasure or a host involves.
 * - `reads`: a reading of a sign, kept beside the sign it reads (§4).
 * - `request`: the erasure request a receipt answers. It moved here from the health modality on
 *   2026-10-22 (founder): the erasure kinds that use it are the substrate's since WP2.
 */
export declare const CORE_REF_ROLES: readonly ["supersedes", "retracts", "attachment", "origin", "subject", "signer", "peer", "holder", "operator", "reads", "request"];
/** One of `CORE_REF_ROLES`. */
export type CoreRefRole = (typeof CORE_REF_ROLES)[number];
/** The modality name the core is registered under. */
export declare const SUBSTRATE = "substrate";
/**
 * Adds a modality's roles to the vocabulary. Called once, at import time, by the module that
 * defines the modality's incidences. Registering the same roles again under the same name is a
 * no-op, so a module evaluated twice (a test runner, a bundler) is harmless; a role another
 * modality already owns is an error, because two meanings for one label is the drift a closed
 * vocabulary exists to prevent.
 */
export declare function registerRefRoles(modality: string, roles: readonly string[]): void;
/** Whether `role` is a core role or one some loaded modality registered. */
export declare function isRefRole(role: string): boolean;
/** Every registered role and the modality that owns it, sorted by role. */
export declare function refRoles(): readonly {
    readonly role: string;
    readonly modality: string;
}[];
/**
 * One incidence (ADR-23 §2). `kind` defaults to `entry`, the common case; `at` is when the
 * incidence held, for the few that are time-bound.
 *
 * An `entry` target is checked for a ULID's length and not its alphabet, as `ulidRef` is, so
 * that the readable ids the fixtures use are refs like any other.
 */
export declare const incidenceSchema: z.ZodObject<{
    role: z.ZodString;
    to: z.ZodString;
    kind: z.ZodDefault<z.ZodEnum<z.core.util.ToEnum<RefKind>>>;
    at: z.ZodOptional<z.ZodISODateTime>;
}, z.core.$strict>;
/** One incidence as parsed, with its `kind` filled in. */
export type Incidence = z.output<typeof incidenceSchema>;
/**
 * An incidence in `role` pointing at the row whose id is `to`. Not validated; `assertRefs` does
 * that.
 */
export declare function entryRef(role: string, to: string): Incidence;
/**
 * An incidence in `role` pointing at the key `to`, lowercase hex. Not validated; `assertRefs` does
 * that.
 */
export declare function keyRef(role: string, to: string): Incidence;
/**
 * An incidence in `role` pointing at the blob whose sha256 is `to`. Not validated; `assertRefs`
 * does that.
 */
export declare function blobRef(role: string, to: string): Incidence;
/** What every row carries in its own columns, whatever its kind. */
export interface RowColumns {
    /** Set on an edit: the row it replaces. */
    readonly supersedesId: string | null;
    /** Set on a tombstone: the row it hides. */
    readonly targetId: string | null;
}
/**
 * The incidences every row has from its columns and its attachments, before its kind adds any:
 * `supersedes` from an edit, `retracts` from a tombstone, and one `attachment` per photograph or
 * document, by sha256 (ADR-23 §1's first three rows). Attachments are a table beside the row, so
 * the caller passes their digests.
 */
export declare function columnRefs(row: RowColumns, attachments?: readonly string[]): Incidence[];
/**
 * The one order an incidence list is kept in: by role, then target, then kind, with an exact
 * duplicate dropped. `entry_refs` is keyed by row, role and target, so a list in this order is
 * what makes an index rebuilt from `entries` byte-identical to the one written on insert.
 */
export declare function normaliseRefs(refs: readonly Incidence[]): Incidence[];
/** Throws when a list holds an incidence the vocabulary or the target shapes refuse. */
export declare function assertRefs(refs: readonly Incidence[]): void;
