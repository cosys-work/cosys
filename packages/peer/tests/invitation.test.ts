import { describe, expect, it } from 'vitest';

import { bytesToHex, ed25519, toBase64 } from '../src/deps.ts';
import { signAssertion, vettedAssertion } from '../src/assertions.ts';
import { INVITATION_PREFIX, readInvitation, vettingOf } from '../src/invitation.ts';

const NOW = Date.parse('2026-11-01T00:00:00Z');
const OPERATOR_SEED = new Uint8Array(32).fill(7);
const OPERATOR = bytesToHex(ed25519.getPublicKey(OPERATOR_SEED));
const UNIT = bytesToHex(ed25519.getPublicKey(new Uint8Array(32).fill(9)));

const text = (value: object) =>
  `${INVITATION_PREFIX}${toBase64(new TextEncoder().encode(JSON.stringify(value)))}`;

describe('an invitation, read by the public posts app (ADR-25 §3)', () => {
  it('reads the operator, the code and the date, and refuses the expired and the malformed', () => {
    const invitation = { operator: OPERATOR, code: 'ab'.repeat(16), until: '2026-12-01T00:00:00.000Z' };
    expect(readInvitation(`  ${text(invitation)}\n`, NOW)).toEqual(invitation);
    // Wrapped over lines by a chat app, and in the alphabet a URL takes.
    const written = text(invitation);
    expect(readInvitation(`${written.slice(0, 40)}\n${written.slice(40, 90)}\r\n ${written.slice(90)}`, NOW)).toEqual(invitation);
    expect(readInvitation(written.replace(/\+/g, '-').replace(/=+$/, ''), NOW)).toEqual(invitation);
    expect(readInvitation(text(invitation), Date.parse('2027-01-01T00:00:00Z'))).toBeNull();
    expect(readInvitation(text({ ...invitation, code: 'short' }), NOW)).toBeNull();
    expect(readInvitation('tapp://bridge/1/abc', NOW)).toBeNull();
    expect(readInvitation(`${INVITATION_PREFIX}not base64 json`, NOW)).toBeNull();
  });
});

describe('a vetting, checked by the public posts app', () => {
  const row = (input: Parameters<typeof vettedAssertion>[0], seed = OPERATOR_SEED) =>
    signAssertion(
      { id: '01JAAAAAAAAAAAAAAAAAAAAAAA', deviceId: 'operator', occurredAt: '2026-11-01T00:00:00.000Z', recordedAt: '2026-11-01T00:00:00.000Z' },
      vettedAssertion(input),
      seed,
    );

  it('believes the operator’s vetted_by about this unit, with the licence it grants', () => {
    const vetted = row({ subject: UNIT, validFrom: '2026-11-01T00:00:00.000Z', redistribution: true });
    expect(vettingOf(vetted, UNIT, [OPERATOR], NOW)).toEqual({ operator: OPERATOR, redistribution: true });
    const plain = row({ subject: UNIT, validFrom: '2026-11-01T00:00:00.000Z' });
    expect(vettingOf(plain, UNIT, [OPERATOR], NOW)?.redistribution).toBe(false);
  });

  it('refuses another unit, an operator it does not believe, a changed row and an expired one', () => {
    const vetted = row({ subject: UNIT, validFrom: '2026-11-01T00:00:00.000Z' });
    expect(vettingOf(vetted, OPERATOR, [OPERATOR], NOW)).toBeNull();
    expect(vettingOf(vetted, UNIT, [UNIT], NOW)).toBeNull();
    expect(vettingOf({ ...vetted, occurredAt: '2026-11-02T00:00:00.000Z' }, UNIT, [OPERATOR], NOW)).toBeNull();
    const old = row({ subject: UNIT, validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2026-02-01T00:00:00.000Z' });
    expect(vettingOf(old, UNIT, [OPERATOR], NOW)).toBeNull();
  });
});
