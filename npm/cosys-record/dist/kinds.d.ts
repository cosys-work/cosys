/**
 * Which kinds exist, whose they are, and whether a grant may carry them (the handoff's WP2;
 * `docs/handoff/2026-10-21-cat-pub-substrate.md` §What the substrate must not decide).
 *
 * The substrate does not decide the kinds. Each modality registers its own at import time, with
 * two facts about each: whether it **travels** under an ordinary grant, and whether it is a
 * **control** kind (an act about sharing, never in scope of a revocation or an erasure, never in
 * a timeline). The substrate registers its own control kinds the same way, under `SUBSTRATE`.
 *
 * **`TRAVELS` lives here, beside the kinds, and not in `@cosys/peer`.** It used to be a table in
 * `grants.ts` keyed by every kind. As a registry it has to be filled by the modality that owns
 * each kind, and a modality cannot import `@cosys/peer` to do it: the peer package reads the
 * modalities' shapes, so the import would be a cycle. A kind and whether it travels are one
 * registration, so they are one call.
 *
 * **The default is no.** A kind no loaded modality registered is not a kind (`isKind` is false,
 * and the wire schema refuses it), and it does not travel. The discipline the old table had, that
 * a kind added to an app is a type error until somebody says whether it travels, moves to the
 * modality: each registers from a total map over its own kinds (`@tapp/record`'s `kinds.ts`).
 *
 * @module
 */
import { SUBSTRATE } from './refs.js';
export { SUBSTRATE };
/** What a modality says about each kind it owns. */
export interface KindSpec {
    /** May an ordinary grant carry it? A kind with a route of its own (a reply, a farewell) says no. */
    readonly travels: boolean;
    /** An act about sharing rather than a record: out of every scope, out of `current_entries`. */
    readonly control?: boolean;
    /**
     * Written and signed by another unit, though it sits in the patient's log: a clinic's
     * `clinic:` rows today (ADR-20 §4), a bridge's rows when there are any (ADR-22). No revocation
     * or erasure the patient sends reaches it, whatever device ids its scope names, because the
     * other unit keeps its own signed record (ADR-20 §9, C3). Added 2026-10-22, when the rule moved
     * here from a test of the clinic's prefix in `@cosys/peer`'s `revocation.ts`.
     */
    readonly authoredByAnother?: boolean;
    /**
     * A route of its own beside the grant, for a kind that does not travel under one: the registry's
     * third answer, beside yes and no (ADR-22 §3 as amended 2026-11-02, the demo build's call 3).
     * `paired_clinic` was the first: the row goes **to a clinic the patient is paired with, and to
     * nothing else**, when that clinic's grant carries lab results, whole and with its writer's
     * signed directory entry beside it. Only `bridge:import` carries it; `request_parties` is the
     * `pay:` class's (ADR-28 §11). `travels` stays `false`,
     * so no ordinary grant, view or retraction ever lets such a row out; the route that may is
     * `@cosys/peer`'s `lab-forward.ts`, and it asks `relayOf` rather than testing a prefix.
     */
    readonly relay?: Relay;
    /**
     * The kind's payload schema, which `registerKinds` reads for a number about a person (ADR-23 §5
     * as amended 2026-11-06, rule 4; PLAN M50-11): a kind whose schema has a score, rank, rating,
     * trust or reputation field anywhere in it is refused. A modality joins its schema map to its
     * specs with `withSchemas`. Read at registration only; not kept.
     */
    readonly schema?: unknown;
}
/**
 * A kind's route beside the grant (`KindSpec.relay`).
 *
 * - `paired_clinic`: to a clinic the patient is paired with, and to nothing else (`bridge:import`).
 * - `request_parties`: to a payment request's parties only, the payee that co-signed it and the
 *   payer it names, and to the bridge it went to (ADR-28 §11, call 3, 2026-11-05). The `pay:`
 *   class; `@cosys/peer`'s `pay-rows.ts` says who may receive which.
 */
/**
 * `scope_parties`, `concerned_units` and `run_parties` are the `derived:` class's (ADR-27 §3): an
 * aggregate to the parties its scope names, a finding to the operator and the units it concerns, a
 * simulation to whoever ran it and the operator. Each is a route of its own, never a grant's.
 */
export type Relay = 'paired_clinic' | 'request_parties' | 'scope_parties' | 'concerned_units' | 'run_parties';
/** The registry answers of a control kind: an act about sharing, which never travels. */
type ControlKindSpec = {
    readonly travels: false;
    readonly control: true;
};
/**
 * The substrate's kinds, each motivated by every modality or by none (the handoff's substrate
 * rule). The answers moved here from `TRAVELS` in `@cosys/peer`'s `grants.ts` with their reasons:
 *
 * - **`tombstone` travels.** A retraction is news about a row a peer may hold; the grant scopes it
 *   by the row it retracts, not by its own kind (`grants.ts`, `scopeSubjectOf`).
 * - **`grant` never travels.** A peer has no use for the terms of its own access and every reason
 *   not to see the terms of anyone else's: ADR-16 §2 built a database per relationship so that
 *   family structure would not be disclosable, and a list of grants is family structure written out.
 * - **`revoke` travels only as a farewell**, through `viewForState`, which sends the one revocation
 *   that ends this peer's access and nothing else. No here is what stops a grant sending every
 *   other revocation the patient ever made, which would tell a son the month his sister was cut off.
 * - **The two erasure kinds do not travel.** ADR-17's flow is between the patient and a holder,
 *   by a route of its own with its own decision, not this one by inheritance.
 * - **`assert` does not travel** (ADR-23 §5, 2026-10-21, PLAN M20-4). An assertion goes only
 *   between the two parties it names (`paired_with`), which a grant cannot express. It needs a
 *   route of its own, as the clinic's replies have, and until there is one none leaves the phone.
 * - **`adopt` does not travel** (ADR-21 §7 as amended 2026-11-24; PLAN M62-3). An adoption is hers,
 *   for her own devices: it goes to her own other installs with her shares (the sibling sync), and
 *   to nobody else, whose devices another person's adoption does not move.
 */
export declare const SUBSTRATE_KINDS: {
    readonly tombstone: {
        readonly travels: true;
    };
    readonly grant: ControlKindSpec;
    readonly revoke: ControlKindSpec;
    readonly erasure_request: ControlKindSpec;
    readonly erasure_receipt: ControlKindSpec;
    readonly erasure_held: ControlKindSpec;
    readonly assert: ControlKindSpec;
    readonly adopt: ControlKindSpec;
};
/** The name of one of the substrate's own kinds. */
export type SubstrateKind = keyof typeof SUBSTRATE_KINDS;
/**
 * The fields of a zod schema whose names score a person, wherever they sit: in nested objects, the
 * elements of arrays and tuples, a union's options, a record's values, an optional's or a pipe's
 * inside. Walked through zod's own definitions (`_zod.def`), so a schema of any shape is read whole.
 */
export declare function scoringFields(schema: unknown): readonly string[];
/** A modality's specs, each with its kind's payload schema beside it for `registerKinds` to read. */
export declare function withSchemas<K extends string>(specs: Readonly<Record<K, KindSpec>>, schemas: Readonly<Record<string, unknown>>): Readonly<Record<K, KindSpec>>;
/**
 * Gives the registry a modality's payload schemas for kinds it has already registered, when the
 * schemas live in a module that the kinds' own module cannot import (the record's, posts'). It
 * decides nothing about what travels: a kind not registered, or registered by another modality, is
 * an error, and a schema with a field that scores a person is refused, as `registerKinds` refuses it
 * (ADR-23 §5 as amended, rule 4; PLAN M50-11).
 */
export declare function registerKindSchemas(modality: string, schemas: Readonly<Record<string, unknown>>): void;
/**
 * Adds a modality's kinds. Called once, at import time, by the module that defines them.
 * Registering the same kinds again with the same answers under the same name is a no-op, so a
 * module evaluated twice (a test runner, a bundler) is harmless. A kind another modality owns is
 * an error, and so is the same modality changing its answer: whether a kind travels is decided
 * once, in source, never by whichever module happened to load last.
 */
export declare function registerKinds(modality: string, kinds: Readonly<Record<string, KindSpec>>): void;
/** Whether some loaded modality, or the substrate, registered `kind`. */
export declare function isKind(kind: string): boolean;
/** Whether an ordinary grant may carry `kind`. No for a kind nobody registered. */
export declare function travelsUnderGrant(kind: string): boolean;
/** The route `kind` has beside the grant, or `undefined` for none (a kind nobody registered has none). */
export declare function relayOf(kind: string): Relay | undefined;
/** Whether `kind` is an act about sharing. No for a kind nobody registered. */
export declare function isControlKind(kind: string): boolean;
/** Whether another unit wrote and signed `kind`, so no scope of the patient's reaches it. */
export declare function isAuthoredByAnother(kind: string): boolean;
/** The modality that registered `kind`, or `undefined`. */
export declare function modalityOf(kind: string): string | undefined;
/** Every registered kind with its owner and answers, sorted by kind. */
export declare function registeredKinds(): readonly {
    readonly kind: string;
    readonly modality: string;
    readonly travels: boolean;
    readonly control: boolean;
    readonly authoredByAnother: boolean;
    readonly relay?: Relay;
}[];
