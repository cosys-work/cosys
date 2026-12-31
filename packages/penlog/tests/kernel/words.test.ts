import { describe, expect, it } from 'vitest';

import vectors from '../../vectors/words-v1.json';
import { MARKS, ORDERS, parseWords, seen } from '../../src/kernel/words.ts';

describe('parseWords, on the vectors that every language answers', () => {
  it('has the same two lists', () => {
    expect(MARKS).toEqual(vectors.marks);
    expect(ORDERS).toEqual(vectors.orders);
  });

  it.each(vectors.cases)('$why: $given', ({ given, text, found }) => {
    expect(parseWords(given)).toEqual({ text, found });
  });

  it('finds nothing more in what it has parsed', () => {
    for (const { text } of vectors.cases) {
      expect(parseWords(text).text).toBe(text);
      expect(seen(text)).toBe(text);
    }
  });
});
