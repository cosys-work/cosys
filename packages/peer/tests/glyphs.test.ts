import { describe, expect, it } from 'vitest';

import { CONFIRMATION_EMOJI, CONFIRMATION_EMOJI_COUNT } from '../src/pairing.ts';
import { artFor, CONFIRMATION_GLYPH, glyphFor } from '../src/glyphs.ts';

/**
 * The confirmation pictures, as the app actually draws them (ADR-18 §4).
 *
 * The package names the sixty-four and this maps each to a codepoint. What these tests protect
 * is the property a confirmation screen depends on absolutely: **two people looking at the same
 * code see the same four pictures, and four different ones.**
 */
describe('the sixty-four confirmation glyphs', () => {
  it('covers every id the package names', () => {
    for (const id of CONFIRMATION_EMOJI) {
      expect(glyphFor(id), id).toBeTruthy();
    }
    expect(Object.keys(CONFIRMATION_GLYPH)).toHaveLength(CONFIRMATION_EMOJI.length);
  });

  it('gives no two ids the same picture', () => {
    // A collision is two different codes that look identical on the confirmation screen, which
    // is the one failure this screen cannot survive — a patient would confirm a pairing that
    // does not match and be told it did.
    const glyphs = CONFIRMATION_EMOJI.map(glyphFor);
    expect(new Set(glyphs).size).toBe(glyphs.length);
  });

  it('has sixty-four of them, because the code is six bits per picture', () => {
    // Not cosmetic: `confirmationCode` takes six bits per picture and 64 is what makes that
    // free of modulo bias. A list of 63 or 65 is a biased code.
    expect(CONFIRMATION_EMOJI).toHaveLength(64);
    expect(CONFIRMATION_EMOJI_COUNT).toBe(4);
  });

  it('draws nothing newer than Emoji 12.0, so a pilot handset does not show a box', () => {
    // Emoji 12.0 is Android 10. Seven original ids had no codepoint under that floor and were
    // replaced in the package before pairing shipped. A tofu box is worse than a vendor
    // difference: two people can talk about a Samsung apple and a Pixel apple, and cannot talk
    // about □.
    //
    // The check is on the codepoints rather than on a version table: every emoji added in 13.0
    // and 14.0 sits in the ranges below, which is what makes this assertable at all.
    const tooNew = (glyph: string) =>
      [...glyph].some((char) => {
        const code = char.codePointAt(0) ?? 0;
        return (
          (code >= 0x1fa70 && code <= 0x1faff) || // Symbols and Pictographs Extended-A: 12.0+
          (code >= 0x1f6dc && code <= 0x1f6df) // the 14.0 transport additions, `wheel` included
        );
      });

    // `chair` (U+1FA91) and `kite` (U+1FA81) are in Extended-A and are **Emoji 12.0**, which is
    // the floor rather than above it. Named individually so the range check stays simple and
    // an exception is a claim somebody has to make rather than a hole in a regex.
    const atTheFloor = new Set(['🪑', '🪁']);

    for (const id of CONFIRMATION_EMOJI) {
      const glyph = glyphFor(id);
      if (atTheFloor.has(glyph)) continue;
      expect(tooNew(glyph), `${id} → ${glyph} needs a newer Android than the pilot has`).toBe(
        false,
      );
    }
  });

  it('carries no clinical picture, because of where this screen appears', () => {
    // ADR-09 §B: this screen is shown at the moment somebody decides to share a medical
    // record, and a picture that looks like a symbol of the thing being shared invites a
    // reading that is not there.
    const clinical = ['💊', '💉', '🩸', '❤️', '🫀', '🩺', '🏥', '🌡️'];
    const drawn = new Set(CONFIRMATION_EMOJI.map(glyphFor));
    for (const glyph of clinical) expect(drawn.has(glyph)).toBe(false);
  });
});

describe('the bundled pictures (founder, 2026-10-23; ADR-18 §4 as amended)', () => {
  it('draw every id, from one set, as a self-contained SVG with nothing that runs or reaches out', () => {
    for (const id of CONFIRMATION_EMOJI) {
      const art = artFor(id);
      expect(art.startsWith('<svg '), id).toBe(true);
      // No namespace: the package names no host, not even a schema's (check-no-egress).
      expect(art).not.toMatch(/https?:/);
      expect(art).toMatch(/viewBox="0 0 128 128"/);
      expect(art).not.toMatch(/<script|\son[a-z]+=|href=|<image|<foreignObject/i);
    }
  });

  it('give no two ids the same picture', () => {
    expect(new Set(CONFIRMATION_EMOJI.map((id) => artFor(id))).size).toBe(CONFIRMATION_EMOJI.length);
  });
});
