import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { fromBase64, toBase64 } from '../src/base64.ts';

describe('toBase64', () => {
  it('matches Node for random buffers of every padding length', () => {
    for (let length = 0; length < 40; length += 1) {
      const bytes = new Uint8Array(length).map((_, index) => (index * 37 + length) % 256);
      expect(toBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
    }
  });
});

describe('fromBase64', () => {
  it('round-trips every length up to a block boundary and beyond', () => {
    for (let length = 0; length < 40; length += 1) {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 37 + 11) % 256);
      expect(fromBase64(toBase64(bytes))).toEqual(bytes);
    }
  });

  it('accepts input with and without padding', () => {
    expect(fromBase64('QQ==')).toEqual(Uint8Array.from([65]));
    expect(fromBase64('QQ')).toEqual(Uint8Array.from([65]));
  });

  it('throws rather than decoding nonsense — a wrong salt is a verifier that never matches', () => {
    expect(() => fromBase64('not base64!')).toThrow(TypeError);
  });
  it('reads random bytes as Node does, padded or not', () => {
    for (let length = 0; length < 300; length += 1) {
      const bytes = randomBytes(length);
      const text = bytes.toString('base64');
      for (const given of [text, text.replace(/=/g, '')])
        expect(Buffer.from(fromBase64(given)).equals(bytes)).toBe(true);
    }
  });

  it('refuses a character outside the alphabet wherever it stands', () => {
    for (const bad of ['-', '_', ' ', '\n', '=', '\0', '\x7f', '\u0100', '\u0141', '\u{1f600}'])
      for (let length = 1; length < 10; length += 1)
        for (let at = 0; at < length; at += 1) {
          const text = 'A'.repeat(at) + bad + 'A'.repeat(length - at);
          expect(() => fromBase64(text), JSON.stringify(text)).toThrow(TypeError);
        }
  });
});
