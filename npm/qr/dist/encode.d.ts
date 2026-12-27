/**
 * A QR symbol, encoded in repo (ADR-01 §4's precedent, ADR-18 "The peer install" §4).
 *
 * ## Why this is not a library
 *
 * ADR-01 §7: *"A dependency outside the stack list needs an ADR, not a note in the PR
 * description."* §4 of the same ADR already decided the shape of the answer for the charts —
 * *"No charting library. Chart components live in `src/features/review/charts/*`"* — and the
 * reasoning transfers: a QR symbol is a published algorithm with a fixed output, the subset
 * this app needs is one mode and one error-correction level, and the alternative is a runtime
 * dependency on the pairing path, which is the one path where a supply-chain problem would be
 * handing somebody else's key to a patient.
 *
 * The trade is the same too, and it is real: the tables in `versions.ts` are ours to keep
 * right. What makes that safe is the fixtures — a reference encoder's output for every version
 * from 1 to 10, reproduced module for module. A wrong table entry, a wrong Galois product or a
 * misplaced alignment pattern changes the symbol, and the comparison is exact.
 *
 * ## Byte mode only
 *
 * A pairing invite is `tapp://pair/1/` and base64url, which alphanumeric mode cannot carry
 * (it has no lowercase and no `-` or `_`). Numeric and kanji modes have nothing to offer here.
 * One mode is also one character-count header and one capacity table, which is most of why
 * this file is readable.
 *
 * ## What it returns, and what draws it
 *
 * A boolean matrix, no styling and no SVG. `src/features/pairing/QrCode.tsx` draws it, exactly
 * as `glucose-chart.ts` computes a layout that `GlucoseChart.tsx` draws — so the algorithm is
 * testable on a laptop and the drawing is a separate, smaller thing to get wrong.
 */
export interface QrSymbol {
    /** Modules along one side, quiet zone excluded. */
    readonly size: number;
    /** The QR version, 1 to 20: the smallest that holds the text at level M. */
    readonly version: number;
    /** Which of the eight mask patterns was applied. */
    readonly mask: number;
    /** `modules[row][col]`, true where the module is dark. */
    readonly modules: readonly (readonly boolean[])[];
}
/** Thrown by {@link encodeQr} when the text does not fit a version 20 symbol at level M. */
export declare class QrTooLongError extends Error {
    /** Says how many bytes the text took, against the version 20 limit. */
    constructor(bytes: number);
}
/** Options for {@link encodeQr}. */
export interface QrOptions {
    /**
     * Force a mask instead of scoring all eight.
     *
     * For tests. Mask choice changes how easily a scanner reads the symbol and never whether it
     * is valid, which is exactly what makes it the right thing to pin when comparing against
     * another encoder: two correct encoders can disagree here and agree everywhere else.
     */
    readonly mask?: number;
}
/**
 * Encodes `text`, as UTF-8 in byte mode at level M, in the smallest version that holds it,
 * with the mask that scores lowest on the standard's penalty rules unless `options.mask` pins
 * one. Throws {@link QrTooLongError} when the text does not fit version 20.
 */
export declare function encodeQr(text: string, options?: QrOptions): QrSymbol;
/**
 * How hard a masked symbol is to read, lower being better (ISO/IEC 18004 §7.8.3.1).
 *
 * Four rules: long runs of one shade, solid two-by-two blocks, anything that looks like a
 * finder pattern, and an overall bias towards dark or light.
 *
 * **Rule three is the ISO form, which includes the four light modules.** Some widely used
 * encoders check only the seven-module `1011101` and pick a different mask because of it. Both
 * produce valid symbols — the mask is recorded in the format bits and a scanner simply undoes
 * it — which is why the fixtures pin the mask when comparing against another encoder rather
 * than expecting agreement here.
 */
export declare function penalty(modules: readonly (readonly boolean[])[]): number;
