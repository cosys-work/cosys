import { describe, expect, it } from 'vitest';

import { bytesToHex, ed25519, toBase64, utf8 } from '../src/deps.ts';
import { createDirectoryClient, signDirectoryRecord, verifyDirectoryRecord } from '../src/directory.ts';
import { identityFromSeed } from '../src/identity.ts';
import { addressOf } from '../src/mailbox.ts';

/**
 * A record signed before 2026-10-30 may carry `nostr` and `nostrProof` (ADR-22 §5 as amended):
 * it is read and the fields ignored, never refused.
 */
const person = identityFromSeed('device-person', new Uint8Array(32).fill(5));
const address = addressOf(person);
const NOW = Date.parse('2026-10-30T09:00:00Z');

/** A record as a 2026-10-24 phone signed it: the Nostr fields inside the signed bytes. */
function legacyRecord() {
  const record = {
    identity: bytesToHex(person.publicKey),
    mailbox: `mbx-${bytesToHex(person.publicKey)}`,
    mailboxKey: toBase64(address.mailboxKey),
    mailboxCertificate: toBase64(address.certificate),
    endpoint: null,
    deposits: [],
    nostr: 'ab'.repeat(32),
    nostrProof: '0'.repeat(128),
    updatedAt: '2026-10-29T09:00:00Z',
  };
  const bytes = utf8(
    JSON.stringify({
      identity: record.identity,
      mailbox: record.mailbox,
      mailboxKey: record.mailboxKey,
      mailboxCertificate: record.mailboxCertificate,
      endpoint: record.endpoint,
      deposits: [],
      groups: {},
      nostr: record.nostr,
      nostrProof: record.nostrProof,
      updatedAt: record.updatedAt,
    }),
  );
  return { record, signature: toBase64(ed25519.sign(bytes, person.secretKey)) };
}

describe('a directory record that still carries the retired Nostr fields', () => {
  it('verifies, whatever the old proof says, since nothing checks it any more', () => {
    expect(verifyDirectoryRecord(legacyRecord())).toBe(true);
  });

  it('is handed back without them', async () => {
    const signed = legacyRecord();
    const client = createDirectoryClient({
      server: 'http://localhost',
      now: () => NOW,
      fetch: (async () => new Response(JSON.stringify(signed))) as typeof fetch,
    });
    const record = await client.lookup(person.publicKey);
    expect(record.identity).toBe(signed.record.identity);
    expect('nostr' in record).toBe(false);
    expect('nostrProof' in record).toBe(false);
  });

  it('is still refused when somebody edits them after signing', () => {
    const signed = legacyRecord();
    expect(
      verifyDirectoryRecord({
        ...signed,
        record: { ...signed.record, nostr: 'cd'.repeat(32) } as typeof signed.record,
      }),
    ).toBe(false);
  });

  it('is never written by a record signed now', () => {
    const fresh = signDirectoryRecord(person, {
      mailboxKey: toBase64(address.mailboxKey),
      mailboxCertificate: toBase64(address.certificate),
      endpoint: null,
      deposits: [],
      updatedAt: '2026-10-30T09:00:00Z',
    });
    expect(verifyDirectoryRecord(fresh)).toBe(true);
    expect(Object.keys(fresh.record)).not.toContain('nostr');
  });
});
