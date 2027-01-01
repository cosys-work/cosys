import { describe, expect, it } from 'vitest';

import { VALIDATE_DOC_UPDATE } from '../src/rules.ts';

// The function as CouchDB runs it, from its source.
type Validate = (newDoc: Record<string, unknown>, oldDoc: unknown, userCtx: unknown, secObj: unknown) => void;
const validate = new Function(`return (${VALIDATE_DOC_UPDATE});`)() as Validate;

const from = 'a'.repeat(64);
const depositor = { roles: ['deposit', `dep-${from}`] };
const frame = (extra: Record<string, unknown> = {}) => ({ _id: 'f1', from, frame: 'AAAA', at: new Date().toISOString(), ...extra });
const stamp = { digest: 'b'.repeat(64), at: new Date().toISOString(), key: 'c'.repeat(64), signature: 'd'.repeat(128) };
const taken = (doc: Record<string, unknown>): boolean => {
  try {
    validate(doc, null, depositor, {});
    return true;
  } catch {
    return false;
  }
};

describe('the mailbox rules and the receipt stamp', () => {
  it('take a frame with no stamp', () => {
    expect(taken(frame())).toBe(true);
  });

  it('take a frame carrying the service stamp', () => {
    expect(taken(frame({ stamp }))).toBe(true);
  });

  it('keep a stamp to its four fields', () => {
    expect(taken(frame({ stamp: { ...stamp, note: 'x' } }))).toBe(false);
    expect(taken(frame({ stamp: 'not an object' }))).toBe(false);
    expect(taken(frame({ stamp: [stamp] }))).toBe(false);
  });

  it('bound each part of a stamp', () => {
    expect(taken(frame({ stamp: { ...stamp, digest: 'b'.repeat(63) } }))).toBe(false);
    expect(taken(frame({ stamp: { ...stamp, key: 'Z'.repeat(64) } }))).toBe(false);
    expect(taken(frame({ stamp: { ...stamp, signature: 'd'.repeat(129) } }))).toBe(false);
    expect(taken(frame({ stamp: { ...stamp, at: 'x'.repeat(33) } }))).toBe(false);
  });

  it('still refuse any other field', () => {
    expect(taken(frame({ note: 'x' }))).toBe(false);
  });
});
