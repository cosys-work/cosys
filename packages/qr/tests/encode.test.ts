import { describe, expect, it } from 'vitest';

import extended from './extended.json';
import reference from './reference.json';
import { errorCorrection, generatorPolynomial, multiply } from '../src/galois.ts';
import { encodeQr, penalty, QrTooLongError } from '../src/encode.ts';
import { dataCodewords, MAX_VERSION, sizeOf, VERSIONS } from '../src/versions.ts';

/**
 * The encoder, against another encoder's output, module for module.
 *
 * ## Why fixtures and not a hand-written expectation
 *
 * ADR-01 §4's precedent buys an in-repo implementation at the price of owning the tables in
 * `versions.ts` and the arithmetic in `galois.ts`. A symbol built from a wrong table still
 * draws a tidy square, so the only assertion worth anything is an exact comparison with a
 * reference — `test/fixtures/qr/reference.json` is `qrcode-generator` 2.0.4's output for one
 * string at every version from 1 to 10, generated once, checked in, and never run in CI.
 *
 * **The mask is not pinned, and that is the point of the "exactly one" below.** Mask choice is
 * a heuristic for how easily a scanner reads the symbol; it is recorded in the format bits and
 * a reader simply undoes it, so two correct encoders can disagree about it and agree about
 * everything else. Asserting that exactly one of this encoder's eight candidates reproduces the
 * reference proves the codewords, the error correction, the interleave and every function
 * pattern — a single wrong bit anywhere would break all eight — while leaving the heuristic
 * free. This encoder uses the ISO rule three, including the four light modules and counting the
 * quiet zone as light; `qrcode-generator` checks the seven-module run alone, and the two pick
 * different masks for nine of these thirteen strings.
 *
 * ## What was checked once and cannot be checked here
 *
 * On 2026-09-22 every one of these thirteen strings was rendered at all eight masks — 104
 * symbols — into a pixel buffer with a four-module quiet zone and read back with `jsQR` 1.4.0,
 * an independent decoder. All 104 decoded to exactly the string they were built from. That is
 * the assertion this file cannot make, because it would mean a decoder in `devDependencies`
 * for one test; it is recorded here so that the claim has a
 * date and a method rather than being inherited.
 */
/**
 * Versions 11 to 20 were added on 2026-10-02 for the clinic's desk code (PLAN M13-D3): the
 * first string that needs each version, and the longest version 20 holds, from the same
 * `qrcode-generator` 2.0.4, each decoded back to its string by `jsQR` 1.4.0 when generated.
 */
const vectors = [...reference, ...extended] as readonly {
  label: string;
  text: string;
  version: number;
  rows: string[];
}[];

const render = (text: string, mask: number): string[] =>
  encodeQr(text, { mask }).modules.map((row) => row.map((dark) => (dark ? '1' : '0')).join(''));

describe('against a reference encoder', () => {
  it.each(vectors.map((vector) => [vector.label, vector] as const))(
    'reproduces %s exactly, at exactly one mask',
    (_label, vector) => {
      const matching = [0, 1, 2, 3, 4, 5, 6, 7].filter(
        (mask) => render(vector.text, mask).join('\n') === vector.rows.join('\n'),
      );
      // Exactly one: zero means the codewords or the layout are wrong, and more than one would
      // mean two masks produce the same symbol, which cannot happen.
      expect(matching).toHaveLength(1);
      expect(encodeQr(vector.text).version).toBe(vector.version);
    },
  );

  it('covers every version this encoder can produce', () => {
    // A table row nothing exercises is a table row nobody proofread.
    const covered = new Set(vectors.map((vector) => vector.version));
    expect([...covered].sort((a, b) => a - b)).toEqual(
      Object.keys(VERSIONS).map(Number).sort((a, b) => a - b),
    );
  });
});

describe('the version tables', () => {
  it('accounts for every codeword in the symbol', () => {
    for (const [version, spec] of Object.entries(VERSIONS)) {
      const blocks = spec.groups.reduce((total, [count]) => total + count, 0);
      const data = spec.groups.reduce((total, [count, per]) => total + count * per, 0);
      // The arithmetic a transcription error breaks: data plus error correction is the whole
      // symbol, and every block carries the same number of error-correction codewords.
      expect(data + blocks * spec.ecPerBlock).toBe(spec.totalCodewords);
      expect(dataCodewords(Number(version))).toBe(data);
    }
  });

  it('puts alignment centres inside the symbol, starting at six', () => {
    for (const [version, spec] of Object.entries(VERSIONS)) {
      if (spec.alignment.length === 0) continue;
      expect(spec.alignment[0]).toBe(6);
      expect(spec.alignment[spec.alignment.length - 1]).toBe(sizeOf(Number(version)) - 7);
    }
  });
});

describe('choosing a version', () => {
  it('grows only when the message does', () => {
    // The boundary is where an off-by-one in the capacity arithmetic shows: fourteen bytes is
    // the most a version 1 symbol holds at level M once the mode and count headers are paid.
    expect(encodeQr('a'.repeat(14)).version).toBe(1);
    expect(encodeQr('a'.repeat(15)).version).toBe(2);
  });

  it('refuses a message it cannot hold rather than truncating it', () => {
    // A truncated invite encodes to a symbol that scans perfectly and pairs with nobody —
    // which is the failure the pairing checksum exists to turn into a refusal, arriving one
    // layer earlier and silently.
    expect(() => encodeQr('a'.repeat(4000))).toThrow(QrTooLongError);
    expect(() => encodeQr('a'.repeat(4000))).toThrow(new RegExp(`version ${MAX_VERSION}`));
  });

  it('measures bytes rather than characters', () => {
    // A Devanagari character is three bytes in UTF-8, so a name in Nepali fills a symbol
    // three times faster than the same number of Latin letters.
    expect(encodeQr('क'.repeat(5)).version).toBe(encodeQr('a'.repeat(15)).version);
  });
});

describe('the field arithmetic', () => {
  it('multiplies as GF(256) does', () => {
    expect(multiply(0, 42)).toBe(0);
    expect(multiply(1, 42)).toBe(42);
    // 0x80 * 2 overflows the byte and wraps by the primitive polynomial 0x11d.
    expect(multiply(0x80, 2)).toBe(0x1d);
  });

  it('builds a generator polynomial of the right degree, monic', () => {
    for (const degree of [10, 16, 26]) {
      const poly = generatorPolynomial(degree);
      expect(poly).toHaveLength(degree + 1);
      expect(poly[0]).toBe(1);
    }
  });

  it('produces a remainder that divides cleanly', () => {
    const data = Uint8Array.from([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17]);
    const ec = errorCorrection(data, 10);
    expect(ec).toHaveLength(10);
    // The defining property: appending the remainder makes the whole thing divisible, so
    // re-running the division over data plus remainder leaves zero.
    const combined = Uint8Array.from([...data, ...ec]);
    expect([...errorCorrection(combined, 10)].every((byte) => byte === 0)).toBe(true);
  });
});

describe('the mask penalty', () => {
  it('prefers a mixed symbol to a blank one', () => {
    const size = 21;
    const blank = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
    const real = encodeQr('HELLO WORLD').modules;
    // An all-light grid is every rule at once: long runs, solid blocks, and as far from half
    // dark as it is possible to be.
    expect(penalty(blank)).toBeGreaterThan(penalty(real));
  });

  it('is what picks the mask, and picks the lowest of the eight', () => {
    const chosen = encodeQr('tapp://pair/1/AAAA').mask;
    const scores = [0, 1, 2, 3, 4, 5, 6, 7].map((mask) =>
      penalty(encodeQr('tapp://pair/1/AAAA', { mask }).modules),
    );
    expect(scores[chosen]).toBe(Math.min(...scores));
  });
});
