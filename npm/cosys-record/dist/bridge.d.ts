/**
 * The rows a bridge writes (ADR-22 §2, §3; PLAN M19-2): their kinds, their envelope and the bytes
 * a signature covers.
 *
 * A bridge is a peer with two faces: toward a foreign protocol it is whatever that protocol needs,
 * and toward the network it writes rows into one patient's record, signed under its own key, as a
 * clinic does (ADR-20 §4). This module is the shape of those rows and nothing else: it has no
 * keys (`@cosys/peer`'s `bridge-rows.ts` signs and checks), no loop (`@cosys/bridge`), and no
 * protocol (`@tapp/bridge-lab` and whatever follows it).
 *
 * **The kinds are named here and registered elsewhere** (`bridge-kinds.ts`). An app loads this
 * module to check a row; it holds the kinds only when it imports `bridge-kinds.ts`, which is the
 * act of deciding that its store accepts them. TApp's store takes every registered kind that is
 * not a control kind (`MAY_ARRIVE`), so registering them wherever the shape is read would let a
 * bridge's rows in before TApp's landing rule checks them (`docs/cat-pub/progress.md`, Owed).
 *
 * **Every payload is an envelope**, as a clinic's is: the bridge's key, the patient it is for,
 * the instance that wrote it (its own key, derived from the bridge's, and that key's signature),
 * the body, and the bridge key's signature over all of it. The two signatures are ADR-20 §4's:
 * the bridge key is what the patient paired with, and the instance key is the operator's own
 * accountability for which running copy (the estate's, a clinic node's) wrote the row.
 *
 * @module
 */
import { z } from 'zod';
import { incidenceSchema } from './refs.js';
import { type SignedRowHeader } from './signed.js';
/**
 * The modality the `bridge:` kinds are registered under, rather than the substrate's
 * (`bridge-kinds.ts`).
 */
export declare const BRIDGE_MODALITY = "bridge";
/** The kinds of row a bridge writes into a patient's record. */
export declare const BRIDGE_KINDS: readonly ["bridge:import", "bridge:message", "bridge:ack", "bridge:receipt"];
/** One of `BRIDGE_KINDS`. */
export type BridgeKind = (typeof BRIDGE_KINDS)[number];
/**
 * Whether `kind` is one of `BRIDGE_KINDS`. A check of the name only: it does not say whether
 * `bridge-kinds.ts` has registered them in this process.
 */
export declare function isBridgeKind(kind: string): kind is BridgeKind;
/** The registry answers of a `bridge:` kind that is a record. */
type BridgeRecordSpec = {
    readonly travels: false;
    readonly authoredByAnother: true;
};
/** The same, for the one kind with a route to a paired clinic (ADR-22 §3 as amended 2026-11-02). */
type BridgeForwardedSpec = BridgeRecordSpec & {
    readonly relay: 'paired_clinic';
};
/** The registry answers of a `bridge:` kind that is an act about sharing. */
type BridgeControlSpec = {
    readonly travels: false;
    readonly control: true;
    readonly authoredByAnother: true;
};
/**
 * What each kind is, for the registry (ADR-22 §3). **None travels**: a bridged row reaches its
 * one patient by the bridge's own route and is never sent on from the phone under any grant.
 * *Amended 2026-11-02 (the demo build's call 3): `bridge:import` alone has a route of its own,
 * `paired_clinic`*: a lab's result goes on, whole, to a clinic the patient shares lab results
 * with, and to nothing else; `message`, `ack` and `receipt` have none. Each
 * is **authored by another unit**, so no revocation or erasure scope of the patient's reaches it:
 * the bridge keeps its own record and answers an erasure with `bridge:receipt`. The receipt and
 * the acknowledgement are acts about sharing (control kinds), as `erasure_receipt` is.
 */
export declare const BRIDGE_KIND_SPECS: {
    readonly 'bridge:import': BridgeForwardedSpec;
    readonly 'bridge:message': BridgeRecordSpec;
    readonly 'bridge:ack': BridgeControlSpec;
    readonly 'bridge:receipt': BridgeControlSpec;
};
/**
 * Adds a modality's `bridge:import` body shapes, by name. A name is a lowercase letter followed by
 * up to 39 lowercase letters or underscores. Throws on a malformed name or on a name another
 * modality registered, before registering any of `shapes`; the same modality registering a name
 * again replaces its schema.
 *
 * `standsFor` names, for a shape a patient's phone may forward, the modality's own kind the import
 * stands for (the health modality's `lab_analyte` stands for `lab_result`). A patient's revocation
 * or erasure scoped by that kind then reaches a forwarded copy too (ADR-20 §9 as amended
 * 2026-11-03), since the copy's own kind, `bridge:import`, is not a word a patient scopes by.
 * Every name in it must be one of `shapes`.
 */
export declare function registerImportShapes(modality: string, shapes: Readonly<Record<string, z.ZodType>>, standsFor?: Readonly<Record<string, string>>): void;
/**
 * The schema registered under an import shape name, or `undefined` when no loaded modality
 * registered it.
 */
export declare function importShape(name: string): z.ZodType | undefined;
/**
 * The kind an import of shape `name` stands for (`registerImportShapes`' `standsFor`), or
 * `undefined` when it stands for none or no loaded modality registered the shape.
 */
export declare function importStandsFor(name: string): string | undefined;
/** The longest foreign object an import keeps inline; a larger one is kept by its digest. */
export declare const FOREIGN_TEXT_MAX = 16000;
/**
 * The longest text a `bridge:message` carries, as string length; also the bound on a receipt's
 * `foreignKeeps`.
 */
export declare const BRIDGE_MESSAGE_MAX = 2000;
/**
 * The foreign object an import was translated from, kept beside the translation because a
 * translation is a reading of it (ADR-23 §4): verbatim when it is small, by digest when it is not.
 */
export declare const foreignObjectSchema: z.ZodUnion<readonly [
    z.ZodObject<{
        mediaType: z.ZodString;
        text: z.ZodString;
    }, z.core.$strict>,
    z.ZodObject<{
        mediaType: z.ZodString;
        sha256: z.ZodString;
        bytes: z.ZodInt;
    }, z.core.$strict>
]>;
/** The foreign object an import was translated from: inline text, or a digest and a byte count. */
export type ForeignObject = z.infer<typeof foreignObjectSchema>;
declare const refs: z.ZodArray<typeof incidenceSchema>;
/**
 * The body schema of each `bridge:` kind. Every body but a receipt's names exactly one `origin`;
 * an import's `body` must parse as the registered shape its `as` names; an acknowledgement names
 * one `subject` row and a receipt one `request` row. At most 16 refs on any of them.
 */
export declare const bridgeBodySchemas: {
    readonly 'bridge:import': z.ZodObject<{
        refs: typeof refs;
        as: z.ZodString;
        body: z.ZodUnknown;
        foreign: typeof foreignObjectSchema;
    }, z.core.$strict>;
    readonly 'bridge:message': z.ZodObject<{
        refs: typeof refs;
        text: z.ZodString;
    }, z.core.$strict>;
    readonly 'bridge:ack': z.ZodObject<{
        refs: typeof refs;
    }, z.core.$strict>;
    readonly 'bridge:receipt': z.ZodObject<{
        refs: typeof refs;
        requestHash: z.ZodString;
        purgedAt: z.ZodISODateTime;
        purged: z.ZodArray<z.ZodString>;
        backups: z.ZodObject<{
            retentionDays: z.ZodInt;
        }, z.core.$strict>;
        foreignKeeps: z.ZodString;
    }, z.core.$strict>;
};
/** The parsed body of a `bridge:` kind. */
export type BridgeBody<K extends BridgeKind = BridgeKind> = z.infer<(typeof bridgeBodySchemas)[K]>;
/**
 * A `bridge:` body as a writer supplies it, before parsing fills defaults such as an incidence's
 * `kind`.
 */
export type BridgeBodyInput<K extends BridgeKind = BridgeKind> = z.input<(typeof bridgeBodySchemas)[K]>;
/** The running copy of the bridge that wrote a row: a label from its configuration, and its key. */
export declare const bridgeActorSchema: z.ZodObject<{
    instance: z.ZodString;
    key: z.ZodString;
    signature: z.ZodString;
}, z.core.$strict>;
/** The running copy of the bridge that wrote a row, as parsed. */
export type BridgeActor = z.infer<typeof bridgeActorSchema>;
/** The signed envelope every bridged row's payload is, around the body its kind names. */
type BridgeEnvelope<K extends BridgeKind> = z.ZodObject<{
    bridge: z.ZodString;
    patient: z.ZodString;
    actor: typeof bridgeActorSchema;
    body: (typeof bridgeBodySchemas)[K];
    signature: z.ZodString;
}, z.core.$strict>;
/** The payload schema of each `bridge:` kind: the signed envelope around that kind's body. */
export declare const bridgePayloadSchemas: {
    readonly 'bridge:import': BridgeEnvelope<'bridge:import'>;
    readonly 'bridge:message': BridgeEnvelope<'bridge:message'>;
    readonly 'bridge:ack': BridgeEnvelope<'bridge:ack'>;
    readonly 'bridge:receipt': BridgeEnvelope<'bridge:receipt'>;
};
/** The parsed payload of a `bridge:` row: the envelope and its body. */
export type BridgePayload<K extends BridgeKind = BridgeKind> = z.infer<(typeof bridgePayloadSchemas)[K]>;
/** The origin a bridged row names, or `null` for a receipt, which answers a request instead. */
export declare function originOfRow(payload: BridgePayload): string | null;
/**
 * The context line that opens the bytes a bridged row's two signatures cover (`bridgeRowMessage`).
 */
export declare const BRIDGE_ROW_CONTEXT = "tapp-bridge/row/v1";
/**
 * What the bridge key and the instance key both sign: the context line, the row header, the
 * patient, the bridge key, the instance without its signature, and the body. ADR-20 §4's shape
 * with `tapp-bridge/row/v1` for `tapp-clinic/row/v1`, so a clinic's signed row can never be
 * replayed as a bridge's or the other way about.
 */
export declare function bridgeRowMessage(header: SignedRowHeader, payload: {
    readonly bridge: string;
    readonly patient: string;
    readonly actor: Omit<BridgeActor, 'signature'> & {
        readonly signature?: string;
    };
    readonly body: unknown;
}): Uint8Array;
export {};
