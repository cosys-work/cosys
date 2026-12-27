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
import { sharedMap } from './shared.js';
export { SUBSTRATE };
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
export const SUBSTRATE_KINDS = {
    tombstone: { travels: true },
    grant: { travels: false, control: true },
    revoke: { travels: false, control: true },
    erasure_request: { travels: false, control: true },
    erasure_receipt: { travels: false, control: true },
    // ADR-17 §9 item 4 as amended 2026-12-17 (PLAN M67-3): a desk's signed word that it holds a
    // request. It travels by the erasure route, as a receipt does, never by a grant.
    erasure_held: { travels: false, control: true },
    assert: { travels: false, control: true },
    adopt: { travels: false, control: true },
};
/** A kind's name: a word, or a class prefix and a word (`view:plan`, `clinic:ack`, `bridge:receipt`). */
const KIND_NAME = /^[a-z][a-z_]{0,39}(?::[a-z][a-z_]{0,39})?$/;
const registry = sharedMap('kinds', () => Object.entries(SUBSTRATE_KINDS).map(([kind, spec]) => [kind, { modality: SUBSTRATE, ...spec }]));
const same = (a, b) => a.travels === b.travels &&
    (a.control ?? false) === (b.control ?? false) &&
    (a.authoredByAnother ?? false) === (b.authoredByAnother ?? false) &&
    a.relay === b.relay;
/**
 * **No kind carries a number about a person** (ADR-23 §5 as amended, rule 4; AGENTS.md C6): the
 * words a field may not be named with, as a whole word of its name (`score`, `trustScore`,
 * `user_rating`), in any case. A measurement is named for what it measures, never for a standing.
 */
const SCORING_WORDS = new Set([
    'score',
    'scores',
    'scoring',
    'rank',
    'ranks',
    'ranking',
    'rankings',
    'rating',
    'ratings',
    'trust',
    'reputation',
]);
const wordsOf = (name) => name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== '')
    .map((word) => word.toLowerCase());
/**
 * The fields of a zod schema whose names score a person, wherever they sit: in nested objects, the
 * elements of arrays and tuples, a union's options, a record's values, an optional's or a pipe's
 * inside. Walked through zod's own definitions (`_zod.def`), so a schema of any shape is read whole.
 */
export function scoringFields(schema) {
    const found = [];
    const seen = new Set();
    const visit = (node, path) => {
        if (typeof node !== 'object' || node === null || seen.has(node))
            return;
        seen.add(node);
        const def = node._zod?.def;
        if (def === undefined)
            return;
        if (def['type'] === 'object' && typeof def['shape'] === 'object' && def['shape'] !== null) {
            for (const [name, child] of Object.entries(def['shape'])) {
                const here = path === '' ? name : `${path}.${name}`;
                if (wordsOf(name).some((word) => SCORING_WORDS.has(word)))
                    found.push(here);
                visit(child, here);
            }
        }
        if (def['type'] === 'lazy' && typeof def['getter'] === 'function')
            visit(def['getter'](), path);
        for (const [key, value] of Object.entries(def)) {
            if (key === 'shape')
                continue;
            if (Array.isArray(value))
                for (const item of value)
                    visit(item, path);
            else
                visit(value, path);
        }
    };
    visit(schema, '');
    return [...new Set(found)];
}
/** A modality's specs, each with its kind's payload schema beside it for `registerKinds` to read. */
export function withSchemas(specs, schemas) {
    return Object.fromEntries(Object.entries(specs).map(([kind, spec]) => {
        const schema = schemas[kind];
        return [kind, schema === undefined ? spec : { ...spec, schema }];
    }));
}
/**
 * Gives the registry a modality's payload schemas for kinds it has already registered, when the
 * schemas live in a module that the kinds' own module cannot import (the record's, posts'). It
 * decides nothing about what travels: a kind not registered, or registered by another modality, is
 * an error, and a schema with a field that scores a person is refused, as `registerKinds` refuses it
 * (ADR-23 §5 as amended, rule 4; PLAN M50-11).
 */
export function registerKindSchemas(modality, schemas) {
    for (const [kind, schema] of Object.entries(schemas)) {
        const owner = registry.get(kind);
        if (owner === undefined || owner.modality !== modality)
            continue;
        const scoring = scoringFields(schema);
        if (scoring.length > 0)
            throw new Error(`\`${kind}\` carries a number about a person (${scoring.join(', ')}); no kind scores a person (ADR-23 §5)`);
    }
}
/**
 * Adds a modality's kinds. Called once, at import time, by the module that defines them.
 * Registering the same kinds again with the same answers under the same name is a no-op, so a
 * module evaluated twice (a test runner, a bundler) is harmless. A kind another modality owns is
 * an error, and so is the same modality changing its answer: whether a kind travels is decided
 * once, in source, never by whichever module happened to load last.
 */
export function registerKinds(modality, kinds) {
    if (modality === SUBSTRATE)
        throw new Error('the substrate registers its own kinds');
    for (const [kind, spec] of Object.entries(kinds)) {
        if (!KIND_NAME.test(kind))
            throw new Error(`\`${kind}\` is not a kind name`);
        const owner = registry.get(kind);
        if (owner === undefined)
            continue;
        if (owner.modality !== modality) {
            throw new Error(`the kind \`${kind}\` is already ${owner.modality}'s; ${modality} cannot register it`);
        }
        if (!same(owner, spec))
            throw new Error(`${modality} registered \`${kind}\` twice, differently`);
    }
    for (const [kind, spec] of Object.entries(kinds)) {
        if (spec.schema === undefined)
            continue;
        const scoring = scoringFields(spec.schema);
        if (scoring.length > 0)
            throw new Error(`\`${kind}\` carries a number about a person (${scoring.join(', ')}); no kind scores a person (ADR-23 §5)`);
    }
    for (const [kind, spec] of Object.entries(kinds)) {
        if (spec.relay !== undefined && spec.travels)
            throw new Error(`\`${kind}\` travels under a grant and cannot have a route of its own too`);
        registry.set(kind, {
            modality,
            travels: spec.travels,
            control: spec.control ?? false,
            authoredByAnother: spec.authoredByAnother ?? false,
            ...(spec.relay === undefined ? {} : { relay: spec.relay }),
        });
    }
}
/** Whether some loaded modality, or the substrate, registered `kind`. */
export function isKind(kind) {
    return registry.has(kind);
}
/** Whether an ordinary grant may carry `kind`. No for a kind nobody registered. */
export function travelsUnderGrant(kind) {
    return registry.get(kind)?.travels ?? false;
}
/** The route `kind` has beside the grant, or `undefined` for none (a kind nobody registered has none). */
export function relayOf(kind) {
    return registry.get(kind)?.relay;
}
/** Whether `kind` is an act about sharing. No for a kind nobody registered. */
export function isControlKind(kind) {
    return registry.get(kind)?.control ?? false;
}
/** Whether another unit wrote and signed `kind`, so no scope of the patient's reaches it. */
export function isAuthoredByAnother(kind) {
    return registry.get(kind)?.authoredByAnother ?? false;
}
/** The modality that registered `kind`, or `undefined`. */
export function modalityOf(kind) {
    return registry.get(kind)?.modality;
}
/** Every registered kind with its owner and answers, sorted by kind. */
export function registeredKinds() {
    return [...registry]
        .map(([kind, spec]) => ({
        kind,
        modality: spec.modality,
        travels: spec.travels,
        control: spec.control ?? false,
        authoredByAnother: spec.authoredByAnother ?? false,
        ...(spec.relay === undefined ? {} : { relay: spec.relay }),
    }))
        .sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
}
