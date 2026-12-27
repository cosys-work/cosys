/**
 * Models are boxes (ADR-41 §1): Mealy machines whose state is a fold of their log
 * (`Box R := Mealy R (List R)`, `spec/Macer/Box.lean`), and views are folds over the log.
 *
 * `run` folds a log in its canonical order, so a model is log-determined by construction: two
 * computers holding the same records reach the same state. The law kit checks the stronger claim a
 * monotone model makes, that any arrival order reaches it too (`spec/Macer/AsOf.lean`, `recv_fold`).
 *
 * @module
 */
import { canonical } from './log.js';
/** The state after reading every record of the log, in canonical order. */
export function run(m, log) {
    return fold(m, log.records());
}
/** The state after reading `records` in the order given. */
export function fold(m, records) {
    let s = m.init;
    for (const r of records)
        s = m.step(s, r);
    return s;
}
/** The records a model emits reading a log, in order. */
export function outputs(m, log) {
    let s = m.init;
    const out = [];
    for (const r of log.records()) {
        if (m.emit)
            out.push(...m.emit(s, r));
        s = m.step(s, r);
    }
    return out;
}
/** A view read from a model's final state. */
export const viewOf = (m, project, name = m.name) => ({
    name,
    of: (records) => project(fold(m, [...records].sort(canonical))),
});
/** Read a view of a log. */
export const read = (v, log) => v.of(log.records());
/** Read a view as of record time `t` (ADR-37 §14): the cut, then the view. */
export const readAsOf = (v, log, t) => v.of(log.asOf(t).records());
/** Structural equality used when a view or merge gives none. */
export const jsonEquals = (a, b) => JSON.stringify(normal(a)) === JSON.stringify(normal(b));
const normal = (x) => {
    if (x instanceof Set)
        return {
            __set: [...x]
                .map(normal)
                .map((v) => JSON.stringify(v))
                .sort(),
        };
    if (x instanceof Map)
        return {
            __map: [...x.entries()].map(([k, v]) => [JSON.stringify(normal(k)), normal(v)]).sort(),
        };
    if (Array.isArray(x))
        return x.map(normal);
    if (x && typeof x === 'object') {
        const o = x;
        return Object.fromEntries(Object.keys(o)
            .sort()
            .map((k) => [k, normal(o[k])]));
    }
    return x;
};
