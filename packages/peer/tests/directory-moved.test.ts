import { describe, expect, it } from 'vitest';

import { signRotation } from '../src/account/rotation.ts';
import { signDirectoryRecord, verifyDirectoryRecord } from '../src/directory.ts';
import { identityFromSeed } from '../src/identity.ts';
import { addressOf } from '../src/mailbox.ts';
import { toBase64 } from '../src/deps.ts';

/**
 * `movedTo` (the patient app's ADR-03 S11b): her old key's record, published once more after she
 * makes a new key, carries the rotation record both keys signed. It is believed only as a rotation
 * from the record's own key, under her signature.
 */
const oldSeed = new Uint8Array(32).fill(6);
const person = identityFromSeed('device-person', oldSeed);
const address = addressOf(person);
const base = {
  mailboxKey: toBase64(address.mailboxKey),
  mailboxCertificate: toBase64(address.certificate),
  endpoint: null,
  deposits: [],
  updatedAt: '2026-12-31T09:00:00Z',
};
const rotation = signRotation(oldSeed, new Uint8Array(32).fill(7), { id: '01KMOVED00000000000000000A', at: '2026-12-31T08:00:00Z' });

describe("a record's movedTo", () => {
  it('verifies when she signed it, and not when it was added, removed or changed after', () => {
    const moved = signDirectoryRecord(person, { ...base, movedTo: rotation });
    expect(verifyDirectoryRecord(moved)).toBe(true);
    const plain = signDirectoryRecord(person, base);
    expect(verifyDirectoryRecord({ ...plain, record: { ...plain.record, movedTo: rotation } })).toBe(false);
    const { movedTo: _dropped, ...without } = moved.record;
    expect(verifyDirectoryRecord({ ...moved, record: without })).toBe(false);
    const elsewhere = { ...rotation, to: 'f'.repeat(64) };
    expect(verifyDirectoryRecord({ ...moved, record: { ...moved.record, movedTo: elsewhere } })).toBe(false);
  });

  it('is refused as a rotation from another key, or one that does not verify', () => {
    const other = signRotation(new Uint8Array(32).fill(8), new Uint8Array(32).fill(9), { id: '01KMOVED00000000000000000B', at: '2026-12-31T08:00:00Z' });
    expect(verifyDirectoryRecord(signDirectoryRecord(person, { ...base, movedTo: other }))).toBe(false);
    const forged = { ...rotation, toSignature: '0'.repeat(128) };
    expect(verifyDirectoryRecord(signDirectoryRecord(person, { ...base, movedTo: forged }))).toBe(false);
  });
});
