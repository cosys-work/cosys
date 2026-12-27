/**
 * GF(256) and the Reed–Solomon remainder a QR symbol's error correction is (ISO/IEC 18004 §7.5).
 *
 * The field is the one the standard names: 256 elements, primitive polynomial
 * x⁸ + x⁴ + x³ + x² + 1 (`0x11d`), generator 2. Everything below is table lookups over that.
 *
 * Kept apart from the encoder because it is the half with no QR in it — a polynomial remainder
 * over a finite field, testable against values worked out by hand, and the place a mistake would
 * be invisible in a rendered symbol (a wrong ECC byte still draws a tidy square).
 */
export declare function multiply(a: number, b: number): number;
/**
 * The generator polynomial for `degree` error-correction codewords: ∏(x − α^i), i < degree.
 *
 * Returned highest-power-first with a leading 1, which is what makes the division below a
 * plain XOR of the shifted generator.
 */
export declare function generatorPolynomial(degree: number): Uint8Array;
/** The `degree` error-correction codewords for one block of data codewords. */
export declare function errorCorrection(data: Uint8Array, degree: number): Uint8Array;
