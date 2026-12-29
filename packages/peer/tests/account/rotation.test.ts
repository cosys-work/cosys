import { describe, expect, it } from 'vitest';

import { bytesToHex, ed25519 } from '../../src/deps.ts';
import { foldRotations, signedInChain, signRotation, verifyRotation, type RotationRow } from '../../src/account/rotation.ts';

/** ADR-03 S11b: a rotation record names her new key, and her rows keep verifying under the chain. */
const seed = (n: number) => new Uint8Array(32).fill(n);
const key = (n: number) => bytesToHex(ed25519.getPublicKey(seed(n)));

const rotate = (from: number, to: number, at: string, id = `01R${from}${to}`): RotationRow =>
  signRotation(seed(from), seed(to), { id, at });

describe('rotation records', () => {
  it('are signed by both keys, and refused when either signature or field is wrong', () => {
    const row = rotate(1, 2, '2026-11-29T10:00:00+05:45');
    expect(row).toMatchObject({ from: key(1), to: key(2) });
    expect(verifyRotation(row)).toBe(true);
    expect(verifyRotation({ ...row, to: key(3) })).toBe(false);
    expect(verifyRotation({ ...row, toSignature: row.fromSignature })).toBe(false);
    expect(verifyRotation({ ...row, at: '2026-11-30T10:00:00+05:45' })).toBe(false);
    expect(() => signRotation(seed(1), seed(1), { id: 'x', at: 'y' })).toThrow();
  });

  it('fold into a chain from the paired key, in any order and however often they arrive', () => {
    const a = rotate(1, 2, '2026-11-29T10:00:00+05:45');
    const b = rotate(2, 3, '2026-12-01T10:00:00+05:45');
    for (const rows of [[a, b], [b, a], [b, a, b, a]]) {
      const chain = foldRotations(rows, key(1));
      expect(chain.keys).toEqual([key(1), key(2), key(3)]);
      expect(chain.current).toBe(key(3));
      expect(chain.forked).toBe(false);
    }
    // Another receiver, paired after the first rotation, starts its chain there.
    expect(foldRotations([a, b], key(2)).keys).toEqual([key(2), key(3)]);
  });

  it('stops at a key that named two successors, and takes neither', () => {
    const chain = foldRotations([rotate(1, 2, '2026-11-29T10:00:00Z'), rotate(1, 3, '2026-11-29T11:00:00Z')], key(1));
    expect(chain).toMatchObject({ keys: [key(1)], current: key(1), forked: true });
  });

  it('passes over a record that loops back or that nobody signed', () => {
    const a = rotate(1, 2, '2026-11-29T10:00:00Z');
    const back = rotate(2, 1, '2026-11-30T10:00:00Z');
    expect(foldRotations([a, back], key(1)).keys).toEqual([key(1), key(2)]);
    expect(foldRotations([{ ...a, fromSignature: 'f'.repeat(128) }], key(1)).keys).toEqual([key(1)]);
  });

  it('keeps her old rows hers, and refuses what the old key signs after it was retired', () => {
    const chain = foldRotations([rotate(1, 2, '2026-11-29T10:00:00+05:45')], key(1));
    // Signed by the old key the day before: still hers, bytes unchanged.
    expect(signedInChain(chain, key(1), '2026-11-28T09:00:00+05:45')).toBe(true);
    // The same instant in another offset is the same moment.
    expect(signedInChain(chain, key(1), '2026-11-29T04:15:00Z')).toBe(true);
    // Signed by the old key after the rotation: whoever still holds it is not her.
    expect(signedInChain(chain, key(1), '2026-11-29T11:00:00+05:45')).toBe(false);
    expect(signedInChain(chain, key(2), '2026-12-05T09:00:00+05:45')).toBe(true);
    expect(signedInChain(chain, key(9), '2026-11-28T09:00:00+05:45')).toBe(false);
  });
});

describe('a fork', () => {
  const chain = foldRotations(
    [rotate(1, 2, '2026-11-29T10:00:00Z'), rotate(1, 3, '2026-11-29T11:00:00Z')],
    key(1),
  );

  it('keeps the old key\u2019s rows from before it, and none after: someone else signs with it too', () => {
    expect(chain.forkedAt).toBe('2026-11-29T10:00:00Z');
    expect(signedInChain(chain, key(1), '2026-11-29T09:59:00Z')).toBe(true);
    expect(signedInChain(chain, key(1), '2026-11-29T10:30:00Z')).toBe(false);
    expect(signedInChain(chain, key(1), '2027-05-01T00:00:00Z')).toBe(false);
    expect(signedInChain(chain, key(1), 'no date')).toBe(false);
    expect(signedInChain(chain, key(2), '2026-11-29T09:00:00Z')).toBe(false);
  });

  it('is not made by a record with no date to order it by', () => {
    expect(verifyRotation(rotate(1, 2, 'soon'))).toBe(false);
  });

  it('counts the earlier of two records to one key, whichever came first', () => {
    const early = rotate(1, 2, '2026-11-01T00:00:00Z', 'a');
    const late = rotate(1, 2, '2026-12-01T00:00:00Z', 'b');
    for (const rows of [[early, late], [late, early]])
      expect(foldRotations(rows, key(1)).since.get(key(2))).toBe('2026-11-01T00:00:00Z');
  });
});
