/**
 * Effects are algebraic (ADR-41 §3): an operation is named with its equations. The kernel effect
 * signature holds every verb the platform supports (ADR-41 §4, call M4); a model is a handler of it.
 *
 * CALM, read as a fact about effect theories: an operation whose equations make it commutative and
 * idempotent runs on any device in any order; one that asks for an absence waits for the seal the
 * signature names.
 *
 * @module
 */
const op = (name, commutative, idempotent, seal, reserved, equations) => ({ name, commutative, idempotent, seal, reserved, equations });
/** ADR-41 §4's table, in order. */
export const KERNEL = [
    op('emit', true, true, null, false, 'idempotent; commutes'),
    op('cosign', true, true, null, false, 'idempotent per key; commutes across keys; reaching quorum is the seal'),
    op('lease', false, false, 'lease', false, 'one holder per thing per interval'),
    op('check_freshness', true, true, 'witness', false, 'a read relative to a witness'),
    op('seal', true, true, 'quorum', true, 'idempotent; after it the claim is positive'),
    op('vote', true, false, 'witness', true, 'once per voter per ballot'),
    op('approve', false, true, 'quorum', true, 'idempotent; one decision per request'),
    op('pay', true, false, 'lease', true, 'once per payment id; amounts add'),
    op('consent', false, true, 'witness', true, 'grants add; a withdrawal is a later record'),
    op('prescribe', true, false, 'quorum', true, 'once per prescription id; co-signed'),
    op('register', true, true, 'quorum', false, 'adds to a roll until the roll is sealed'),
    op('book', false, false, 'lease', false, 'one holder per slot'),
    op('report', true, true, null, false, 'a view emitted as a record over sealed inputs'),
    op('let_deadline_pass', true, true, 'witness', false, 'holds once the time is witnessed'),
    op('publish', false, true, 'quorum', true, 'once per revision'),
    op('destroy', true, true, 'quorum', true, 'body-only erasure, idempotent (ADR-17 §4a)'),
    op('suspend', false, true, 'quorum', true, 'a status window; suspend and resume ordered'),
    op('infer', true, true, null, false, 'same seed and inputs give the same draft; a draft only'),
    op('answer', true, true, null, false, 'emits a draft answer'),
    op('notify', true, true, null, false, 'at least once; the receiver deduplicates by id'),
    op('strike_out', true, true, 'witness', false, 'names the version it strikes; only inside its window (ADR-37 §15)'),
];
/** An effect signature: a set of operations, each named once. */
export class Signature {
    operations;
    byName;
    constructor(operations) {
        this.operations = operations;
        const m = new Map();
        for (const o of operations) {
            if (m.has(o.name))
                throw new Error(`operation declared twice: ${o.name}`);
            m.set(o.name, o);
        }
        this.byName = m;
    }
    /** The operation of that name, if the signature has one. */
    get(name) {
        return this.byName.get(name);
    }
    /** A signature with more operations: a product's verb is reviewed like a new archetype (ADR-41 §4). */
    extend(more) {
        return new Signature([...this.operations, ...more]);
    }
}
/** The kernel's effect signature: every kernel verb with its equations (ADR-41 §4). */
export const kernel = new Signature(KERNEL);
/** CALM: runs on any device, in any order, with no coordination. */
export const coordinationFree = (o) => o.commutative && o.idempotent && o.seal === null;
/** Agents draft, people sign: why this signer may not perform the operation, or `null`. */
export function signRefusal(o, signer) {
    if (o.reserved && signer.kind === 'agent')
        return `${o.name} is reserved: a person signs it (ADR-36)`;
    return null;
}
/**
 * The outcome of a call to an operation: a deferral when the operation waits for a seal (read from
 * the signature, never from the call), otherwise the records its handler emits.
 */
export function stepOutcome(o, awaits, emit) {
    if (o.seal !== null)
        return { kind: 'deferral', deferral: { op: o.name, seal: o.seal, awaits } };
    return { kind: 'effect', records: emit() };
}
/** Whether these seals release the deferral: one of its kind, about its subject. */
export const releases = (d, arrived) => arrived.some((s) => s.seal === d.seal && s.subject === d.awaits);
