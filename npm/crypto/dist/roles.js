/**
 * **Keys by role** (ADR-03, ADR-12 §M; the design page's §3.4, PLAN M30-4 (b)). Nearly twenty kinds
 * of key in `@cosys/peer`, `@cosys/crypto` and the apps are 32 bytes each, and a comment is all
 * that said the telemetry key is never the peer identity. A phantom brand says it to the type
 * checker instead, at no runtime cost:
 *
 * - **`Key<R>`** is what the function that makes or loads a key of role `R` returns.
 * - **`KeyFor<R>`** is what a parameter or a field that holds a key of role `R` takes: a `Key<R>`,
 *   or bytes nobody has branded yet; **a key of another role does not fit**. So the brand is
 *   adopted where keys are made, without every caller changing at once, and the one mistake it
 *   exists for, a key of one role passed where another belongs, stops compiling.
 *
 * The brand is only ever given by {@link asKey}, called where a key is derived, generated or read
 * back from storage. Widening a key to a plain `Uint8Array` (a primitive's parameter) drops the
 * brand, as it should: `sign` does not care whose key it is; the code that chose the key does.
 *
 * @module
 */
/** Brands `bytes` as a key of `role`. Only for the function that derives, generates or loads it. */
export function asKey(role, bytes) {
    void role;
    return bytes;
}
