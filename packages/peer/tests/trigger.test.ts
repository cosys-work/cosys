import { describe, expect, it } from 'vitest';

import { bytesToHex, ed25519 } from '../src/deps.ts';
import {
  decodeTrigger,
  encodeTrigger,
  signTrigger,
  triggerProblem,
  TRIGGER_PREFIX,
  type SignedTrigger,
} from '../src/trigger.ts';

const SEED = new Uint8Array(32).fill(4);
const NOW = Date.parse('2026-10-25T10:00:00.000Z');
const FORM = {
  open: 'form',
  id: 'meal-intake',
  issuedAt: '2026-10-25T00:00:00.000Z',
  expiresAt: '2027-01-25T00:00:00.000Z',
} as const;

describe('a QR trigger (M22-5)', () => {
  it('is signed by the key it names and reads back from its code', () => {
    const trigger = signTrigger(FORM, SEED);
    expect(trigger.signer).toBe(bytesToHex(ed25519.getPublicKey(SEED)));
    expect(triggerProblem(trigger, NOW)).toBeNull();
    const code = encodeTrigger(trigger);
    expect(code.startsWith(TRIGGER_PREFIX)).toBe(true);
    expect(decodeTrigger(` Tapp://Trigger/1/${code.slice(TRIGGER_PREFIX.length)}\n`)).toEqual(
      trigger,
    );
    // Short enough for a QR at arm's length.
    expect(code.length).toBeLessThan(400);
  });

  it('is refused when changed, out of its dates, or asking for something triggers do not open', () => {
    const trigger = signTrigger(FORM, SEED);
    const changed: SignedTrigger = { ...trigger, id: 'other-form' };
    expect(triggerProblem(changed, NOW)).toBe('signature');
    expect(triggerProblem(trigger, Date.parse('2027-02-01'))).toBe('expired');
    expect(triggerProblem(trigger, Date.parse('2026-10-24'))).toBe('not_yet');
    const long = signTrigger({ ...FORM, expiresAt: '2028-01-01T00:00:00.000Z' }, SEED);
    expect(triggerProblem(long, NOW)).toBe('too_long');
    const odd = signTrigger({ ...FORM, open: 'pay' as never }, SEED);
    expect(triggerProblem(odd, NOW)).toBe('shape');
  });

  it('opens a record with no id, and refuses one that names something', () => {
    const record = signTrigger({ ...FORM, open: 'record', id: '' }, SEED);
    expect(triggerProblem(record, NOW)).toBeNull();
    const named = signTrigger({ ...FORM, open: 'record' }, SEED);
    expect(triggerProblem(named, NOW)).toBe('shape');
  });

  it('reads nothing else as a trigger', () => {
    expect(decodeTrigger('tapp://clinic/1/abc')).toBeNull();
    expect(decodeTrigger('tapp://trigger/1/!!!')).toBeNull();
    expect(decodeTrigger(`${TRIGGER_PREFIX}${btoa('[1,2]')}`)).toBeNull();
  });
});
