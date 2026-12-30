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
import { canonical, PenLog } from './log.js';
/**
 * Does the work over a log in memory at once, and over an open one when its records are read. An open log can be of any kind,
 * so every reader here takes whichever the program was given.
 */
const over = (log, work) => 'scan' in log ? PenLog.held(log).then((held) => work(held)) : work(log);
export function run(m, log) {
    return over(log, (held) => fold(m, held.records()));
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
export function read(v, log) {
    return over(log, (held) => v.of(held.records()));
}
export function readAsOf(v, log, t) {
    return over(log, (held) => v.of(held.asOf(t).records()));
}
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
