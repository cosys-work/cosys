/**
 * Each registered kind as a use of one kernel operation (ADR-41 §4; `docs/design/seven-rings.md`,
 * "One kernel signature across apps"). This is the adapter from the apps' kinds to `KERNEL` in
 * `@cosys/meta`: a natural transformation that sends every kind to exactly one operation, so a
 * kind's seal rule is read from the signature. Nothing merges yet; the map makes the table a test.
 *
 * Plain strings, so the substrate takes no dependency on `@cosys/meta`; `test/kernel` checks that
 * every registered kind is here, once, and that every operation named is one of `KERNEL`'s.
 *
 * A correction (`supersedesId`) is `strike_out` whatever its kind, and is read off the row, not
 * the kind.
 *
 * @module
 */
/** The kernel operation each registered kind is a use of, by kind. */
export declare const KIND_OPERATIONS: Readonly<Record<string, string>>;
/** The kernel operation a kind uses, or `undefined` for a kind the map does not name. */
export declare const operationOf: (kind: string) => string | undefined;
