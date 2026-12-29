/**
 * The payloads of the substrate's acts about sharing: a grant, a revocation, an erasure request
 * and its receipt (ADR-16, ADR-17). Moved here from `@tapp/record`'s `schema/payloads/sharing.ts`
 * on 2026-10-22, which re-exports them under the same names.
 *
 * The kinds were the substrate's since the registries (WP2); their shapes were still the health
 * modality's, because each named the health vocabulary: a grant's views were an enum of the health
 * views, a scope's kinds an enum of the patient's kinds, a receipt's kept categories an enum of the
 * clinic's. Each of those is now a question to a registry, asked at parse time, so a modality loaded
 * beside health and the clinic is answered the same way and the substrate names none of them.
 * **What each refuses has not moved**: for the health and clinic modalities the registries hold
 * exactly the old enums, and `@tapp/record`'s `sharing.test.ts` holds them to it.
 *
 * Every one of them is parsed on arrival from a peer. AGENTS.md rule 7 treats a `.tappbak` as
 * untrusted input because "the AEAD proves nobody edited it after it was written; it proves
 * nothing about what wrote it" — and a peer is strictly worse than a file, because a file at
 * least came from the patient.
 *
 * **Strict, like every other payload.** A field nobody expected is rejected rather than stripped,
 * which keeps a silent loss from looking like a successful parse. The cost is that a row from a
 * newer build with a new field does not parse on an older one; the protocol has no version
 * negotiation by design (ADR-14 §3), so the visible failure is the better one.
 *
 * @module
 */
import { z } from 'zod';
/** A device's long-term identity key, lowercase hex. Verified at pairing, never taken on trust. */
export declare const peerKeyHex: z.ZodString;
/**
 * What a revocation's scope may name: everything a receiving device can be holding of the
 * patient's. A kind that travels and is not an act about sharing. For the health modality that is
 * the patient's own kinds, which a full peer holds, and the views, which the narrower peers hold
 * instead: `REVOCABLE_KINDS`. The tombstone is in both lists and so here, though naming it scopes
 * nothing: a retraction is scoped by the row it retracts (`@cosys/peer`'s `grants.ts`).
 */
export declare function isRevocableKind(kind: string): boolean;
/**
 * What a grant's scope may name: a revocable kind that is a record rather than a projection. A
 * grant filters the patient's own log *before* any projection runs, so a view's kind here would
 * be asking to filter on a row that does not exist yet. For the health modality, the patient's
 * own kinds: `PATIENT_ENTRY_KINDS`.
 */
export declare function isGrantScopeKind(kind: string): boolean;
/** A share, as an act with a scope (ADR-16 §3). */
export declare const grantPayloadSchema: z.ZodObject<{
    peer: z.ZodString;
    view: z.ZodString;
    kinds: z.ZodOptional<z.ZodArray<z.ZodString>>;
    from: z.ZodOptional<z.ZodString>;
    to: z.ZodOptional<z.ZodString>;
    attachments: z.ZodBoolean;
    alsoViews: z.ZodOptional<z.ZodArray<z.ZodString>>;
    emergency: z.ZodOptional<z.ZodBoolean>;
}, z.core.$strict>;
/** A grant's payload as parsed. */
export type GrantPayload = z.infer<typeof grantPayloadSchema>;
/**
 * How a revocation ends sharing. With `stop_sending` the receiver keeps what it was given; with
 * `stop_and_remove` it also deletes the rows in scope and their attachments.
 */
export declare const REVOCATION_MODES: readonly ["stop_sending", "stop_and_remove"];
/** One of `REVOCATION_MODES`. */
export type RevocationMode = (typeof REVOCATION_MODES)[number];
/**
 * What a revocation reaches (ADR-16 §1).
 *
 * Named by properties a receiving device can evaluate against rows it holds — which log they
 * came from, what kind they are, when they happened. A scope referring to a grant id would need
 * the peer to have been told about grants, and a grant is the patient's business.
 */
export declare const revocationScopeSchema: z.ZodObject<{
    deviceIds: z.ZodArray<z.ZodString>;
    kinds: z.ZodOptional<z.ZodArray<z.ZodString>>;
    from: z.ZodOptional<z.ZodString>;
    to: z.ZodOptional<z.ZodString>;
}, z.core.$strict>;
/** A revocation's scope as parsed. */
export type RevocationScope = z.infer<typeof revocationScopeSchema>;
/** A revocation: its mode, the peer it is addressed to (absent for every peer), and its scope. */
export declare const revocationPayloadSchema: z.ZodObject<{
    mode: z.ZodEnum<z.core.util.ToEnum<RevocationMode>>;
    peer: z.ZodOptional<z.ZodString>;
    scope: typeof revocationScopeSchema;
}, z.core.$strict>;
/** A revocation's payload as parsed. */
export type RevocationPayload = z.infer<typeof revocationPayloadSchema>;
/**
 * A request that a peer destroy what it holds, and the peer's answer (ADR-17).
 *
 * **Amended 2026-09-23** (ADR-17 §9), when the feature was built on top of them. Both rows carry
 * an Ed25519 signature over their own content, and the receipt carries what §4 lists: the request
 * by id *and* by hash, the scope as the holder read it, what is left, and who answered.
 *
 * **Why a signature on the row when the frame is already authenticated.** The mailbox frame
 * proves who sealed it, and that proof is gone the moment the frame is opened and purged. A
 * receipt is kept for months as the patient's evidence (§8 finding 3), and evidence that
 * depends on a frame nobody kept is not evidence. So the statement signs itself.
 *
 * **A receipt is excluded from nothing.** ADR-17 §8 finding 3: it is the patient's only durable
 * evidence that they asked and were answered, and the Act gives them three months to act on it,
 * so it is in `.tappbak` and it is removed only by `purge`.
 */
/** An Ed25519 signature, lowercase hex. */
export declare const signatureHex: z.ZodString;
/** A SHA-256 digest, lowercase hex. */
export declare const digestHex: z.ZodString;
/**
 * An erasure request: the holder it is addressed to, the requester whose key signs it, the scope,
 * when it was made, and the requester's signature.
 */
export declare const erasureRequestPayloadSchema: z.ZodObject<{
    peer: z.ZodString;
    requester: z.ZodString;
    scope: typeof revocationScopeSchema;
    requestedAt: z.ZodString;
    signature: z.ZodString;
}, z.core.$strict>;
/** An erasure request's payload as parsed. */
export type ErasureRequestPayload = z.infer<typeof erasureRequestPayloadSchema>;
/**
 * Who answered, which decides what the receipt has to say.
 *
 * `install` is an app on somebody's phone. It keeps no backups of its own, so it has no window
 * to state. `archive` is the holder of ADR-17 §1 that does keep backups, and §5 makes the
 * operator's actual retention window **mandatory** in every receipt it signs.
 */
export declare const ERASURE_HOLDERS: readonly ["install", "archive"];
/** One of `ERASURE_HOLDERS`. */
export type ErasureHolder = (typeof ERASURE_HOLDERS)[number];
/** Whether the holder did all of what was asked. A partial answer beats silence (§6). */
export declare const ERASURE_OUTCOMES: readonly ["complete", "partial"];
/** One of `ERASURE_OUTCOMES`. */
export type ErasureOutcome = (typeof ERASURE_OUTCOMES)[number];
/** ADR-16 §1's sentence, which every receipt carries rather than implies. */
export declare const BEYOND_REACH: "exports, copies and anything written down";
/**
 * Adds a modality's kept categories, each with its minimum retention in whole years, 1 to 50. A
 * category name is a lowercase letter followed by up to 39 lowercase letters or underscores.
 * Registering a category again with the same minimum is a no-op; a malformed name, an out-of-range
 * minimum, a category another modality owns, or the same category with a different minimum throws,
 * before any of `categories` is registered.
 */
export declare function registerKeptCategories(modality: string, categories: Readonly<Record<string, {
    readonly minRetentionYears: number;
}>>): void;
/**
 * What an archive kept as its own record when it honoured an erasure: the registered categories,
 * how many rows it signed and keeps, and its retention in years, which is at least the minimum of
 * every category named.
 */
export declare const keptRecordSchema: z.ZodObject<{
    categories: z.ZodArray<z.ZodString>;
    clinicRows: z.ZodInt;
    retentionYears: z.ZodInt;
}, z.core.$strict>;
/** A kept record as parsed. */
export type KeptRecord = z.infer<typeof keptRecordSchema>;
/**
 * What a holder did about one derived artifact an erased row was an input to (ADR-27 §3, rule 2;
 * call 5): rebuilt without the row, or, for a trained model, retired and retrained without it by
 * `retrainBy`, within 90 days of the request. `artifact` is the artifact's row; `kind` its
 * `derived:` kind.
 */
export declare const derivedAnswerSchema: z.ZodObject<{
    artifact: z.ZodString;
    kind: z.ZodString;
    action: z.ZodEnum<{
        rebuilt: 'rebuilt';
        retired: 'retired';
    }>;
    retrainBy: z.ZodOptional<z.ZodString>;
}, z.core.$strict>;
export type DerivedAnswer = z.infer<typeof derivedAnswerSchema>;
/** The most derived artifacts one receipt names; it counts the rest (`derivedMore`). */
export declare const MAX_DERIVED_ANSWERS = 64;
/**
 * A holder's signed answer to an erasure request. An archive states its backup window and an
 * install has none to state; only an archive may carry `blind` or `kept`; and the outcome is
 * `complete` exactly when nothing in scope remains.
 */
export declare const erasureReceiptPayloadSchema: z.ZodObject<{
    peer: z.ZodString;
    requester: z.ZodString;
    requestId: z.ZodString;
    requestHash: z.ZodString;
    holder: z.ZodEnum<z.core.util.ToEnum<ErasureHolder>>;
    outcome: z.ZodEnum<z.core.util.ToEnum<ErasureOutcome>>;
    scope: typeof revocationScopeSchema;
    rowsRemoved: z.ZodInt;
    attachmentsRemoved: z.ZodInt;
    rowsRemaining: z.ZodInt;
    attachmentsRemaining: z.ZodInt;
    completedAt: z.ZodString;
    software: z.ZodString;
    backups: z.ZodOptional<z.ZodObject<{
        retentionDays: z.ZodInt;
        lastCopyExpiresAt: z.ZodString;
    }, z.core.$strict>>;
    beyondReach: z.ZodLiteral<typeof BEYOND_REACH>;
    blind: z.ZodOptional<z.ZodString>;
    kept: z.ZodOptional<typeof keptRecordSchema>;
    derived: z.ZodOptional<z.ZodArray<typeof derivedAnswerSchema>>;
    derivedMore: z.ZodOptional<z.ZodInt>;
    signature: z.ZodString;
}, z.core.$strict>;
/** An erasure receipt's payload as parsed. */
export type ErasureReceiptPayload = z.infer<typeof erasureReceiptPayloadSchema>;
/**
 * A desk's signed statement that it holds an erasure request (ADR-17 §6 and §9 item 4 as amended
 * 2026-12-17; PLAN M67-3). Not an answer: it says the request reached the holder, and the patient's
 * phone shows *delivered* on it and on nothing else. The row's header binds which desk said so
 * (`deviceId`) and when (`occurredAt`); the payload names the request by id and digest, as a
 * receipt does, so it cannot be re-pointed at another ask.
 */
export declare const erasureHeldPayloadSchema: z.ZodObject<{
    peer: z.ZodString;
    requester: z.ZodString;
    requestId: z.ZodString;
    requestHash: z.ZodString;
    signature: z.ZodString;
}, z.core.$strict>;
/** An `erasure_held` payload as parsed. */
export type ErasureHeldPayload = z.infer<typeof erasureHeldPayloadSchema>;
