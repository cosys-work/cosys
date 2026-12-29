import { describe, expect, it } from 'vitest';

import { pairingStanding } from '../src/pairing-standing.ts';

describe('where a pairing stands (PLAN M50-7)', () => {
  it('stands once both ends have signed, waits until then, and is ended by this side alone', () => {
    expect(pairingStanding({ endedHere: false, listedThere: true })).toBe('stands');
    expect(pairingStanding({ endedHere: false, listedThere: false })).toBe('waiting');
    expect(pairingStanding({ endedHere: false, listedThere: null })).toBe('waiting');
    expect(pairingStanding({ endedHere: true, listedThere: true })).toBe('ended');
  });
});
