/**
 * Natural transformations on both sides (ADR-41 §5, call M3).
 *
 * On instances: a `Translation` maps one schema's records to another's, keeps relations (so it keeps
 * composition), and must commute with views: `T(view(L)) = view′(T(L))`. A translation both parties
 * co-signed carries a back-map; one without is lossy and read only as a view (ADR-37 §6 as amended).
 *
 * On models: two handlers of one effect theory are interchangeable when they give equal views for
 * every log (handler independence). Swapping a store or a transport is such a map.
 *
 * @module
 */
import { PenLog } from './log.js';
import { jsonEquals, read } from './model.js';
/** A translation with no back-map: its facts are the translating party's, read only as a view. */
export const isLossy = (t) => t.back === undefined;
/** Apply a translation to one record; `null` for a concept it does not map. */
export function translate(t, r) {
    const to = t.concepts[r.concept];
    if (to === undefined)
        return null;
    const role = t.role ?? ((x) => x);
    return {
        id: r.id,
        concept: to,
        author: r.author,
        stamp: r.stamp,
        entity: r.entity,
        refs: r.refs.map((x) => ({ role: role(x.role), target: x.target })),
        body: t.body(r.concept, r.body),
    };
}
/** Apply a translation to a log, dropping records of concepts it does not map. */
export function translateLog(t, log) {
    const out = [];
    for (const r of log.records()) {
        const m = translate(t, r);
        if (m)
            out.push(m);
    }
    return PenLog.of(out);
}
/**
 * Naturality on one log: reading `before` then mapping the answer equals translating the log then
 * reading `after`.
 */
export function commutes(t, before, after, mapAnswer, log) {
    const left = mapAnswer(read(before, log));
    const right = read(after, translateLog(t, log));
    return (after.equals ?? jsonEquals)(left, right);
}
/** Round trip, for a co-signed translation: `back(T(r)) = r` for every mapped record. */
export function roundTrips(t, log) {
    if (!t.back)
        return false;
    for (const r of log.records()) {
        const there = translate(t, r);
        if (!there)
            continue;
        const home = translate(t.back, there);
        if (!home || !jsonEquals(home, r))
            return false;
    }
    return true;
}
/** Handler independence on one log: the two views agree. */
export const sameView = (a, b, log) => (a.equals ?? jsonEquals)(read(a, log), read(b, log));
// Translations as lenses (ADR-37 §12, rules L2 and L3, on the MACER side).
//
// Read as a lens on logs, `get` is `translateLog(t)` and `put(view, over)` is `putLog`: the view's
// records mapped back, beside the records of `over` whose concept `t` does not map. Those records are
// the complement `translateLog` drops, so keeping them is what makes GetPut hold on a whole log, as
// `restore` does for an ADR-02 payload lens. A translation with no back-map is read only (pen-only
// records are never written through a lens), and the law that matters for it is `injective`.
/** The records of `log` whose concept `t` does not map: what `translateLog` drops. */
export function complementOf(t, log) {
    return PenLog.of(log.records().filter((r) => t.concepts[r.concept] === undefined));
}
/**
 * Put: a log of the target schema written back through a co-signed translation, over a source log
 * whose unmapped records it keeps. Throws for a translation with no back-map, or for a record the
 * back-map does not map.
 */
export function putLog(t, view, over) {
    const back = t.back;
    if (!back)
        throw new Error(`${t.name} has no back-map, so it is read only`);
    const home = [];
    for (const r of view.records()) {
        const m = translate(back, r);
        if (!m)
            throw new Error(`${back.name} does not map ${r.concept}`);
        home.push(m);
    }
    return complementOf(t, over).appendAll(home);
}
/** GetPut on one log: putting back what was read changes nothing, `put(get(L), L) = L`. */
export function getPut(t, log) {
    if (!t.back)
        return false;
    return jsonEquals(putLog(t, translateLog(t, log), log).records(), log.records());
}
/** PutGet on one view and log: reading what was put gives it back, `get(put(V, L)) = V`. */
export function putGet(t, view, over) {
    if (!t.back)
        return false;
    return jsonEquals(translateLog(t, putLog(t, view, over)).records(), view.records());
}
/** A record with its id left out: what a translation has to keep apart. */
const content = (r) => ({
    concept: r.concept,
    author: r.author,
    stamp: r.stamp,
    entity: r.entity,
    refs: r.refs,
    body: r.body,
});
/**
 * Injectivity on one log, the law of a read-only translation: two mapped records that differ in
 * anything but their id still differ once translated, so a signature over the old bytes names one
 * translated record.
 */
export function injective(t, log) {
    const seen = new Map();
    for (const r of log.records()) {
        const m = translate(t, r);
        if (!m)
            continue;
        const there = JSON.stringify(content(m));
        const here = JSON.stringify(content(r));
        const before = seen.get(there);
        if (before !== undefined && before !== here)
            return false;
        seen.set(there, here);
    }
    return true;
}
/**
 * One concept's body map as a payload lens, in the shape `@cosys/record`'s versions use
 * (`upgrade`, `downgrade`, `loses`), so the ADR-02 lens-law kit checks a MACER translation's bodies
 * too. `upgrade` is the translation, `downgrade` its back-map. Needs a co-signed translation.
 */
export function bodyLens(t, concept) {
    const to = t.concepts[concept];
    const back = t.back;
    if (to === undefined)
        throw new Error(`${t.name} does not map ${concept}`);
    if (!back)
        throw new Error(`${t.name} has no back-map, so it is read only`);
    return {
        kind: `${t.name}:${concept}`,
        upgrade: (a) => t.body(concept, a),
        downgrade: (b) => back.body(to, b),
        loses: [],
    };
}
