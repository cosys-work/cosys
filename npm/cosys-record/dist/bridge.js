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
import { isoTimestamp, ulidRef } from './schema/common.js';
import { signedRowMessage } from './signed.js';
import { sharedMap } from './shared.js';
/**
 * The modality the `bridge:` kinds are registered under, rather than the substrate's
 * (`bridge-kinds.ts`).
 */
export const BRIDGE_MODALITY = 'bridge';
/** The kinds of row a bridge writes into a patient's record. */
export const BRIDGE_KINDS = [
    'bridge:import',
    'bridge:message',
    'bridge:ack',
    'bridge:receipt',
];
/**
 * Whether `kind` is one of `BRIDGE_KINDS`. A check of the name only: it does not say whether
 * `bridge-kinds.ts` has registered them in this process.
 */
export function isBridgeKind(kind) {
    return BRIDGE_KINDS.includes(kind);
}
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
export const BRIDGE_KIND_SPECS = {
    'bridge:import': { travels: false, authoredByAnother: true, relay: 'paired_clinic' },
    'bridge:message': { travels: false, authoredByAnother: true },
    'bridge:ack': { travels: false, control: true, authoredByAnother: true },
    'bridge:receipt': { travels: false, control: true, authoredByAnother: true },
};
// ── What an import may carry ───────────────────────────────────────────────────────────────────
/**
 * The shapes a `bridge:import` body may take, registered by the modality that knows them: the
 * health modality's lab analyte, later a CGM series. The substrate cannot know what a lab result
 * is, so it asks, as it asks the view registry what a view is. Re-registering a name under the same
 * modality replaces it (a module evaluated twice); another modality's name is an error.
 */
const importShapes = sharedMap('import-shapes', () => []);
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
export function registerImportShapes(modality, shapes, standsFor = {}) {
    for (const name of Object.keys(standsFor)) {
        if (!Object.hasOwn(shapes, name))
            throw new Error(`\`${name}\` stands for a kind but is not a shape registered with it`);
    }
    for (const name of Object.keys(shapes)) {
        if (!/^[a-z][a-z_]{0,39}$/.test(name))
            throw new Error(`\`${name}\` is not an import shape name`);
        const owner = importShapes.get(name);
        if (owner !== undefined && owner.modality !== modality) {
            throw new Error(`the import shape \`${name}\` is already ${owner.modality}'s; ${modality} cannot register it`);
        }
    }
    for (const [name, schema] of Object.entries(shapes)) {
        const kind = standsFor[name];
        importShapes.set(name, {
            modality,
            schema,
            ...(kind === undefined ? {} : { standsFor: kind }),
        });
    }
}
/**
 * The schema registered under an import shape name, or `undefined` when no loaded modality
 * registered it.
 */
export function importShape(name) {
    return importShapes.get(name)?.schema;
}
/**
 * The kind an import of shape `name` stands for (`registerImportShapes`' `standsFor`), or
 * `undefined` when it stands for none or no loaded modality registered the shape.
 */
export function importStandsFor(name) {
    return importShapes.get(name)?.standsFor;
}
// ── The bodies ─────────────────────────────────────────────────────────────────────────────────
const hex64 = z.string().regex(/^[0-9a-f]{64}$/, 'a key is 64 lowercase hex characters');
const hex128 = z.string().regex(/^[0-9a-f]{128}$/, 'a signature is 128 lowercase hex characters');
/** The longest foreign object an import keeps inline; a larger one is kept by its digest. */
export const FOREIGN_TEXT_MAX = 16_000;
/**
 * The longest text a `bridge:message` carries, as string length; also the bound on a receipt's
 * `foreignKeeps`.
 */
export const BRIDGE_MESSAGE_MAX = 2_000;
/**
 * The foreign object an import was translated from, kept beside the translation because a
 * translation is a reading of it (ADR-23 §4): verbatim when it is small, by digest when it is not.
 */
export const foreignObjectSchema = z.union([
    z.strictObject({
        mediaType: z.string().min(1).max(100),
        text: z.string().min(1).max(FOREIGN_TEXT_MAX),
    }),
    z.strictObject({
        mediaType: z.string().min(1).max(100),
        sha256: hex64,
        bytes: z.int().min(1),
    }),
]);
const refs = z.array(incidenceSchema).max(16);
const originsIn = (list) => list.filter((ref) => ref.role === 'origin');
/** Exactly one `origin`, of the origin kind: a row with none is not a bridged row (ADR-22 §2). */
function oneOrigin(list, context) {
    const origins = originsIn(list);
    if (origins.length !== 1 || origins[0].kind !== 'origin') {
        context.addIssue({
            code: 'custom',
            message: 'a bridged row names exactly one origin',
            path: ['refs'],
        });
    }
}
/**
 * The body schema of each `bridge:` kind. Every body but a receipt's names exactly one `origin`;
 * an import's `body` must parse as the registered shape its `as` names; an acknowledgement names
 * one `subject` row and a receipt one `request` row. At most 16 refs on any of them.
 */
export const bridgeBodySchemas = {
    'bridge:import': z
        .strictObject({
        refs,
        /** The registered import shape `body` has (`registerImportShapes`). */
        as: z.string().regex(/^[a-z][a-z_]{0,39}$/),
        body: z.unknown(),
        foreign: foreignObjectSchema,
    })
        .superRefine((value, context) => {
        oneOrigin(value.refs, context);
        const shape = importShape(value.as);
        if (shape === undefined) {
            context.addIssue({
                code: 'custom',
                message: 'an import shape no loaded modality registered',
                path: ['as'],
            });
        }
        else if (!shape.safeParse(value.body).success) {
            context.addIssue({
                code: 'custom',
                message: 'the body is not the shape it names',
                path: ['body'],
            });
        }
    }),
    'bridge:message': z
        .strictObject({ refs, text: z.string().trim().min(1).max(BRIDGE_MESSAGE_MAX) })
        .superRefine((value, context) => oneOrigin(value.refs, context)),
    /** That a row left through the outward face and what it became (ADR-22 §5, PLAN M19-6). */
    'bridge:ack': z.strictObject({ refs }).superRefine((value, context) => {
        oneOrigin(value.refs, context);
        if (value.refs.filter((ref) => ref.role === 'subject' && ref.kind === 'entry').length !== 1) {
            context.addIssue({
                code: 'custom',
                message: 'an acknowledgement is about one row',
                path: ['refs'],
            });
        }
    }),
    /**
     * The bridge's half of an erasure (ADR-17; ADR-22 §3; PLAN M19-5): the request it answers, by
     * its row and its digest as every receipt names it (ADR-17 §4); the rows it had written for the
     * patient, of which it now keeps no record; its backup window (§5); and, in the operator's own
     * words, what the foreign side keeps and the bridge cannot reach. Said even when it is nothing,
     * so a receipt never implies more than it is.
     */
    'bridge:receipt': z
        .strictObject({
        refs,
        requestHash: hex64,
        purgedAt: isoTimestamp,
        purged: z.array(ulidRef).max(10_000),
        backups: z.strictObject({ retentionDays: z.int().min(0).max(3650) }),
        foreignKeeps: z.string().trim().min(1).max(BRIDGE_MESSAGE_MAX),
    })
        .superRefine((value, context) => {
        if (value.refs.filter((ref) => ref.role === 'request' && ref.kind === 'entry').length !== 1) {
            context.addIssue({
                code: 'custom',
                message: 'a receipt answers one request',
                path: ['refs'],
            });
        }
    }),
};
// ── The envelope ───────────────────────────────────────────────────────────────────────────────
/** The running copy of the bridge that wrote a row: a label from its configuration, and its key. */
export const bridgeActorSchema = z.strictObject({
    instance: z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,39}$/),
    /** The instance's signing key, derived from the bridge's seed and its label. */
    key: hex64,
    /** That key's signature over the same bytes the bridge key signs. */
    signature: hex128,
});
function envelope(kind) {
    return z.strictObject({
        /** The bridge's key: what the patient paired with, and what its directory entry names. */
        bridge: hex64,
        /** The one patient the row is for. Their phone checks it is them. */
        patient: hex64,
        actor: bridgeActorSchema,
        body: bridgeBodySchemas[kind],
        signature: hex128,
    });
}
/** The payload schema of each `bridge:` kind: the signed envelope around that kind's body. */
export const bridgePayloadSchemas = {
    'bridge:import': envelope('bridge:import'),
    'bridge:message': envelope('bridge:message'),
    'bridge:ack': envelope('bridge:ack'),
    'bridge:receipt': envelope('bridge:receipt'),
};
/** The origin a bridged row names, or `null` for a receipt, which answers a request instead. */
export function originOfRow(payload) {
    const origin = payload.body.refs.find((ref) => ref.role === 'origin');
    return origin?.to ?? null;
}
// ── The bytes a signature covers ───────────────────────────────────────────────────────────────
/**
 * The context line that opens the bytes a bridged row's two signatures cover (`bridgeRowMessage`).
 */
export const BRIDGE_ROW_CONTEXT = 'tapp-bridge/row/v1';
/**
 * What the bridge key and the instance key both sign: the context line, the row header, the
 * patient, the bridge key, the instance without its signature, and the body. ADR-20 §4's shape
 * with `tapp-bridge/row/v1` for `tapp-clinic/row/v1`, so a clinic's signed row can never be
 * replayed as a bridge's or the other way about.
 */
export function bridgeRowMessage(header, payload) {
    const { signature: _instanceSignature, ...actor } = payload.actor;
    return signedRowMessage(BRIDGE_ROW_CONTEXT, header, [
        payload.patient,
        payload.bridge,
        actor,
        payload.body,
    ]);
}
