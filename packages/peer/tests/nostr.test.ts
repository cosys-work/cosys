import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { identityFromSeed } from '../src/identity.ts';
import {
  NOSTR_KIND,
  nostrDeletion,
  nostrKeyFrom,
  npubOf,
  nostrPublicKey,
  nostrSafeText,
  nostrTextNote,
  verifyNostrEvent,
} from '../src/nostr.ts';

/** ADR-22 §5 as amended 2026-10-24: the phone signs; the bridge relays what it signed. */
const patient = identityFromSeed('device-patient', new Uint8Array(32).fill(1));
const other = identityFromSeed('device-other', new Uint8Array(32).fill(2));
const AT = 1_790_000_000;

describe('a patient’s Nostr key', () => {
  it('is derived from the seed, the same on a restored phone, and no two people share it', () => {
    const restored = identityFromSeed('another-device', new Uint8Array(32).fill(1));
    expect(nostrPublicKey(patient)).toMatch(/^[0-9a-f]{64}$/);
    expect(nostrPublicKey(restored)).toBe(nostrPublicKey(patient));
    expect(nostrPublicKey(other)).not.toBe(nostrPublicKey(patient));
  });
});

describe('a text note', () => {
  it('has NIP-01’s id, computed independently here, and the author’s signature', () => {
    const note = nostrTextNote(patient, 'Walked to the market and back.\n"Slowly."', AT);
    const serial = `[0,"${note.pubkey}",${AT},1,[],"Walked to the market and back.\\n\\"Slowly.\\""]`;
    expect(note.id).toBe(createHash('sha256').update(serial, 'utf8').digest('hex'));
    expect(note.kind).toBe(NOSTR_KIND.text);
    expect(verifyNostrEvent(note)).toBe(true);
  });

  it('keeps Devanagari and emoji as they are', () => {
    const note = nostrTextNote(patient, 'आज हिँडेँ 🌳', AT);
    expect(note.content).toBe('आज हिँडेँ 🌳');
    expect(verifyNostrEvent(note)).toBe(true);
  });

  it('is refused once anything in it is changed', () => {
    const note = nostrTextNote(patient, 'hello', AT);
    expect(verifyNostrEvent({ ...note, content: 'hullo' })).toBe(false);
    expect(verifyNostrEvent({ ...note, created_at: AT + 1 })).toBe(false);
    expect(verifyNostrEvent({ ...note, pubkey: nostrPublicKey(other) })).toBe(false);
    expect(verifyNostrEvent({ ...note, sig: '0'.repeat(128) })).toBe(false);
  });
});

describe('the text NIP-01 can serialise the same way JSON.stringify does', () => {
  it('drops the control characters NIP-01 would write verbatim, and lone surrogates', () => {
    expect(nostrSafeText('a\u0001b\u007fc')).toBe('abc');
    expect(nostrSafeText('tab\tline\nret\r')).toBe('tab\tline\nret\r');
    expect(nostrSafeText('x\ud800y')).toBe('xy');
    expect(nostrSafeText('🌳')).toBe('🌳');
  });
});

describe('a deletion request (NIP-09)', () => {
  it('names the events it asks to remove, by the same author', () => {
    const note = nostrTextNote(patient, 'hello', AT);
    const deletion = nostrDeletion(patient, [note.id], AT + 60);
    expect(deletion.kind).toBe(NOSTR_KIND.deletion);
    expect(deletion.tags).toEqual([
      ['e', note.id],
      ['k', '1'],
    ]);
    expect(deletion.pubkey).toBe(note.pubkey);
    expect(verifyNostrEvent(deletion)).toBe(true);
  });
});

describe('a Nostr key from what people share (NIP-19)', () => {
  it('reads NIP-19’s own npub example, and the same key as hex', () => {
    // NIP-19's example: npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg.
    const key = '7e7e9c42a91bfef19fa929e5fda1b72e0ebc1a4c1141673e2794234d86addf4e';
    expect(nostrKeyFrom('npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg')).toBe(
      key,
    );
    expect(nostrKeyFrom(key.toUpperCase())).toBe(key);
    expect(
      nostrKeyFrom(`nostr:npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg`),
    ).toBe(key);
  });

  it('writes a key back as NIP-19’s npub', () => {
    const key = '7e7e9c42a91bfef19fa929e5fda1b72e0ebc1a4c1141673e2794234d86addf4e';
    expect(npubOf(key)).toBe('npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg');
    expect(nostrKeyFrom(npubOf(nostrPublicKey(patient)))).toBe(nostrPublicKey(patient));
  });

  it('refuses a broken checksum, another prefix, and anything else', () => {
    expect(
      nostrKeyFrom('npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjpth'),
    ).toBeNull();
    expect(
      nostrKeyFrom('nsec10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg'),
    ).toBeNull();
    expect(nostrKeyFrom('hello')).toBeNull();
  });
});

describe('the same key from the same seed in SOMA’s Rust kernel (ADR-25 §2, 2026-11-01)', () => {
  // `packages/kernel/src/identity.rs` (the shared kernel, PLAN M49-0) holds its derivation to these two values, so a
  // public posts persona's keys are the substrate's for the same seed, in either language.
  it('derives this Nostr key and this unit key from the seed 0x00..0x1f', () => {
    const identity = identityFromSeed('vector', Uint8Array.from({ length: 32 }, (_, i) => i));
    expect(nostrPublicKey(identity)).toBe('24b8201fb08aedbb556e71ea5143f8be0ccb0a463bc56d4f600ae21a90174c7b');
    expect(Buffer.from(identity.publicKey).toString('hex')).toBe(
      '03a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8',
    );
  });
});

