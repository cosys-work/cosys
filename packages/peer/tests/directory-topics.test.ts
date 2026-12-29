import { describe, expect, it } from 'vitest';

import { signDirectoryRecord, verifyDirectoryRecord } from '../src/directory.ts';
import { identityFromSeed } from '../src/identity.ts';
import { addressOf } from '../src/mailbox.ts';
import { toBase64 } from '../src/deps.ts';

/**
 * `onTopics` (ADR-37 §12 T3; PLAN M61-10): an install that carries health rows on nep.work topics
 * says so in its signed record. The client checks it as the service does:
 * under her signature, and only as `true`.
 */
const person = identityFromSeed('device-person', new Uint8Array(32).fill(6));
const address = addressOf(person);
const base = {
  mailboxKey: toBase64(address.mailboxKey),
  mailboxCertificate: toBase64(address.certificate),
  endpoint: null,
  deposits: [],
  updatedAt: '2026-12-18T09:00:00Z',
};

describe("a record's onTopics capability", () => {
  it('verifies when she signed it, and not when it was added or removed after', () => {
    const moved = signDirectoryRecord(person, { ...base, onTopics: true });
    expect(verifyDirectoryRecord(moved)).toBe(true);
    const plain = signDirectoryRecord(person, base);
    expect(verifyDirectoryRecord(plain)).toBe(true);
    expect(verifyDirectoryRecord({ ...plain, record: { ...plain.record, onTopics: true } })).toBe(
      false,
    );
    const { onTopics: _dropped, ...without } = moved.record;
    expect(verifyDirectoryRecord({ ...moved, record: without })).toBe(false);
  });

  it('is refused as anything but true', () => {
    const moved = signDirectoryRecord(person, { ...base, onTopics: true });
    const odd = { ...moved, record: { ...moved.record, onTopics: 'yes' as unknown as true } };
    expect(verifyDirectoryRecord(odd)).toBe(false);
  });
});
