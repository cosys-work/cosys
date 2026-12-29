import { describe, expect, it } from 'vitest';

import { directoryRecordBytes, verifySignedRecord } from '../../mailbox/src/record.ts';
import { fromBase64, toBase64 } from '../src/deps.ts';
import { signDirectoryRecord, verifyDirectoryRecord } from '../src/directory.ts';
import { identityFromSeed } from '../src/identity.ts';
import { addressOf } from '../src/mailbox.ts';

/**
 * **The operators her record names** (ADR-38 §5; PLAN M58-6): ids, in her order, signed. The
 * phone and the service read the same bytes, and both refuse a list that is not one of ids.
 */
const person = identityFromSeed('device-person', new Uint8Array(32).fill(6));
const address = addressOf(person);

const sign = (operators?: readonly string[]) =>
  signDirectoryRecord(person, {
    mailboxKey: toBase64(address.mailboxKey),
    mailboxCertificate: toBase64(address.certificate),
    endpoint: null,
    deposits: [],
    ...(operators === undefined ? {} : { operators }),
    updatedAt: '2026-12-01T09:00:00Z',
  });

describe('the operators a directory record names', () => {
  it('verifies on the phone and at the service, over the same bytes', () => {
    const signed = sign(['np-local', 'np-national']);
    expect(verifyDirectoryRecord(signed)).toBe(true);
    expect(verifySignedRecord(signed)).toBe(true);
    const bytes = new TextDecoder().decode(directoryRecordBytes(signed.record));
    expect(JSON.parse(bytes).operators).toEqual(['np-local', 'np-national']);
  });

  it('leaves a record that names none with the bytes it had', () => {
    const bytes = new TextDecoder().decode(directoryRecordBytes(sign().record));
    expect(bytes).not.toContain('operators');
    expect(verifyDirectoryRecord(sign())).toBe(true);
  });

  it('is refused when the list is changed after signing, or is not a list of ids', () => {
    const signed = sign(['np-local', 'np-national']);
    const reordered = {
      ...signed,
      record: { ...signed.record, operators: ['np-national', 'np-local'] },
    };
    expect(verifyDirectoryRecord(reordered)).toBe(false);
    const url = sign(['https://relay.example.localhost']);
    expect(fromBase64(url.signature).length).toBe(64);
    expect(verifyDirectoryRecord(url)).toBe(false);
    expect(verifyDirectoryRecord(sign([]))).toBe(false);
    // The directory's own id rule: no leading or trailing hyphen (review of #697).
    expect(verifyDirectoryRecord(sign(['np-local-']))).toBe(false);
    expect(verifySignedRecord(sign(['-np-local']))).toBe(false);
  });
});
