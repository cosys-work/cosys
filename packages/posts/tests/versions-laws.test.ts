import { describe, expect, it } from 'vitest';

import { assertLossy, assertRoutesAgree, fc } from '../../cosys-record/tests/lens-laws.ts';
import type { Payload } from '@cosys/record/versions';

import { POST_V2 } from '../src/versions.ts';
import '../src/kinds.ts';

/**
 * `POST_V2` under the laws of a lossy lens (ADR-37 §12 as amended 2026-11-28, rule L2; PLAN
 * M64-1): the version 1 round trip, and GetPut and PutGet through its `restore`, so a post an older
 * phone writes over one with replies off keeps them off.
 */
const field = fc
  .string({ minLength: 1, maxLength: 12 })
  .filter((k) => k !== 'v' && k !== 'replies');
const v1: fc.Arbitrary<Payload> = fc.dictionary(field, fc.jsonValue(), { maxKeys: 6 });
const v2: fc.Arbitrary<Payload> = fc
  .tuple(v1, fc.boolean())
  .map(([p, off]) => ({ ...p, v: 2, ...(off ? { replies: 'off' } : {}) }));

describe('the replies-off lens', () => {
  it('is lossy, and its laws hold', () => {
    expect(POST_V2.loses.length).toBeGreaterThan(0);
    assertLossy(POST_V2, v1, v2);
  });

  it('keeps replies off when an older phone edits the post', () => {
    const over = { text: 'the garden', v: 2, replies: 'off' };
    expect(POST_V2.restore!({ text: 'the garden, again' }, over)).toEqual({
      text: 'the garden, again',
      v: 2,
      replies: 'off',
    });
  });

  it('has one route between its versions, which agrees with itself', () => {
    expect(
      assertRoutesAgree('public:post', [{ text: 'a' }, { text: 'b', v: 2, replies: 'off' }]),
    ).toBe(0);
  });
});
