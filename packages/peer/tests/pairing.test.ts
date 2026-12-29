import { describe, expect, it } from 'vitest';

import { bytesToHex } from '../src/deps.ts';
import { identityFromSeed } from '../src/identity.ts';
import {
  CONFIRMATION_DIGITS,
  CONFIRMATION_EMOJI,
  CONFIRMATION_EMOJI_COUNT,
  confirmationCode,
  createPairingNonce,
  decodePairingInvite,
  decodePairingMessage,
  encodePairingInvite,
  encodePairingMessage,
  MAX_PAIRING_NAME_BYTES,
  opensCommitment,
  pairingCommitment,
  pairingConfirmation,
  PAIRING_URI_PREFIX,
} from '../src/pairing.ts';

/**
 * ADR-18 §4.
 *
 * The cryptography here is not in question and is not what these tests are about. The
 * confirmation code exists because the directory is deliberately not trusted about keys
 * (`directory.ts`), so the only thing between a substituted record and a silent impostor is two
 * people comparing pictures — and every property below is about whether that comparison can be
 * carried out by two people who are not in the same room.
 */

const patient = identityFromSeed('device-patient', new Uint8Array(32).fill(1));
const daughter = identityFromSeed('device-daughter', new Uint8Array(32).fill(2));
const son = identityFromSeed('device-son', new Uint8Array(32).fill(3));

const patientHex = bytesToHex(patient.publicKey);
const daughterHex = bytesToHex(daughter.publicKey);

describe('the pairing string', () => {
  it('round-trips the key and the name', () => {
    const encoded = encodePairingInvite({ peer: patientHex, name: 'Sita' });
    expect(decodePairingInvite(encoded)).toEqual({ peer: patientHex, name: 'Sita' });
  });

  it('is one line a chat app will make tappable', () => {
    const encoded = encodePairingInvite({ peer: patientHex, name: 'Sita' });
    expect(encoded.startsWith(PAIRING_URI_PREFIX)).toBe(true);
    expect(encoded).not.toMatch(/\s/);
    // base64url: `+` and `/` would be mangled by a URL, and `=` by an over-eager linkifier.
    expect(encoded.slice(PAIRING_URI_PREFIX.length)).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('survives the newline a message app puts in the middle of it', () => {
    const encoded = encodePairingInvite({ peer: patientHex, name: 'Sita' });
    const wrapped = `${encoded.slice(0, 30)}\n ${encoded.slice(30)}`;
    // A person who pasted exactly what they were sent did nothing wrong and should not be
    // told they did.
    expect(decodePairingInvite(wrapped)).toEqual({ peer: patientHex, name: 'Sita' });
  });

  it('refuses a truncated paste rather than pairing with nobody', () => {
    // This is what the checksum is for. Without it a string that lost its last characters
    // decodes to a shorter key, the pairing silently goes nowhere, and the patient discovers
    // it days later as an empty screen.
    const encoded = encodePairingInvite({ peer: patientHex, name: 'Sita' });
    expect(decodePairingInvite(encoded.slice(0, encoded.length - 4))).toBeNull();
    expect(decodePairingInvite(encoded.slice(0, encoded.length - 1))).toBeNull();
  });

  it('refuses a string with a character changed', () => {
    const encoded = encodePairingInvite({ peer: patientHex, name: 'Sita' });
    const index = PAIRING_URI_PREFIX.length + 5;
    const swapped = encoded[index] === 'A' ? 'B' : 'A';
    const tampered = encoded.slice(0, index) + swapped + encoded.slice(index + 1);
    expect(decodePairingInvite(tampered)).toBeNull();
  });

  it('reads a code whose scheme a keyboard capitalised (2026-10-05)', () => {
    const encoded = encodePairingInvite({ peer: patientHex, name: 'Sita' });
    const capitalised = `Tapp://${encoded.slice('tapp://'.length)}`;
    expect(decodePairingInvite(capitalised)).toEqual(decodePairingInvite(encoded));
  });

  it('refuses something that is not a pairing string at all', () => {
    // No hostname in the fixtures: `check-no-egress.mjs` reads this package and fails on a
    // host written down anywhere in it, which is correct and caught this line.
    for (const junk of ['', '   ', 'hello', 'tapp://pair/1/', 'tapp://quick/photo', '!!!!']) {
      expect(decodePairingInvite(junk)).toBeNull();
    }
  });

  it('accepts the payload without its scheme, for a patient who pasted only part of it', () => {
    const encoded = encodePairingInvite({ peer: patientHex, name: 'Sita' });
    const bare = encoded.slice(PAIRING_URI_PREFIX.length);
    expect(decodePairingInvite(bare)).toEqual({ peer: patientHex, name: 'Sita' });
  });

  it('carries a Devanagari name without mangling it', () => {
    // ADR-09 §B.9 and the pilot: a name is written in the script the person writes it in.
    const encoded = encodePairingInvite({ peer: patientHex, name: 'सीता' });
    expect(decodePairingInvite(encoded)?.name).toBe('सीता');
  });

  it('bounds the name, in bytes rather than characters', () => {
    // Four bytes per Devanagari character: a limit counted in characters would be a limit
    // three times larger in Nepali than in English, and the one that mattered would be the
    // buffer rather than the rule.
    expect(() =>
      encodePairingInvite({ peer: patientHex, name: 'क'.repeat(MAX_PAIRING_NAME_BYTES) }),
    ).toThrow();
    expect(() =>
      encodePairingInvite({ peer: patientHex, name: 'a'.repeat(MAX_PAIRING_NAME_BYTES) }),
    ).not.toThrow();
  });

  it('accepts no name at all', () => {
    const encoded = encodePairingInvite({ peer: patientHex, name: '' });
    expect(decodePairingInvite(encoded)).toEqual({ peer: patientHex, name: '' });
  });

  it('refuses to encode anything but a 32-byte identity key', () => {
    for (const bad of ['', 'abc', patientHex.toUpperCase(), `${patientHex}00`]) {
      expect(() => encodePairingInvite({ peer: bad, name: 'Sita' })).toThrow();
    }
  });
});

describe('the confirmation code', () => {
  it('is the same on both phones, whichever side computes it', () => {
    // Each side knows the pair of keys but not which is "first". A derivation that depended
    // on who dialled would show two different codes to two people looking at each other, and
    // they would conclude the pairing had failed.
    expect(confirmationCode(patient.publicKey, daughter.publicKey)).toEqual(
      confirmationCode(daughter.publicKey, patient.publicKey),
    );
  });

  it('takes the keys as hex or as bytes and says the same thing', () => {
    expect(confirmationCode(patientHex, daughterHex)).toEqual(
      confirmationCode(patient.publicKey, daughter.publicKey),
    );
  });

  it('differs for a different pair, which is the whole point', () => {
    const withDaughter = confirmationCode(patient.publicKey, daughter.publicKey);
    const withSon = confirmationCode(patient.publicKey, son.publicKey);
    expect(withDaughter).not.toEqual(withSon);
  });

  it('is four pictures from the bundled set and six digits', () => {
    const code = confirmationCode(patient.publicKey, daughter.publicKey);
    expect(code.emoji).toHaveLength(CONFIRMATION_EMOJI_COUNT);
    for (const item of code.emoji) expect(CONFIRMATION_EMOJI).toContain(item);
    expect(code.digits).toMatch(new RegExp(`^\\d{${CONFIRMATION_DIGITS}}$`));
  });

  it('keeps a leading zero, because the digits are read aloud and not counted', () => {
    // `'048213'` is not 48 213. A pair reading five digits to each other when the other
    // phone shows six is a false mismatch, and a false mismatch is how people learn to
    // proceed anyway (§4.2).
    const codes = Array.from({ length: 200 }, (_unused, index) => {
      const other = identityFromSeed('d', new Uint8Array(32).fill((index % 250) + 4));
      return confirmationCode(patient.publicKey, other.publicKey).digits;
    });
    expect(codes.every((digits) => digits.length === CONFIRMATION_DIGITS)).toBe(true);
  });

  it('is stable across attempts, so an interrupted pair need not wonder', () => {
    const first = confirmationCode(patient.publicKey, daughter.publicKey);
    const second = confirmationCode(patient.publicKey, daughter.publicKey);
    expect(second).toEqual(first);
  });

  it('is not derived from a name, because a name is attacker-supplied', () => {
    // §4.2: a confirmation screen that reads out a name has replaced a security property
    // with a comfort, and an impostor types the mother's name. There is no way to pass one.
    const code = confirmationCode(patient.publicKey, daughter.publicKey);
    const invite = decodePairingInvite(encodePairingInvite({ peer: patientHex, name: 'Sita' }))!;
    const impostor = decodePairingInvite(
      encodePairingInvite({ peer: bytesToHex(son.publicKey), name: 'Sita' }),
    )!;
    expect(invite.name).toBe(impostor.name);
    expect(confirmationCode(impostor.peer, daughterHex)).not.toEqual(code);
  });

  it('refuses a device pairing with itself', () => {
    expect(() => confirmationCode(patient.publicKey, patient.publicKey)).toThrow();
  });

  it('spreads over the picture set rather than favouring a corner of it', () => {
    // Not a statistical claim — a smoke test that the index arithmetic is not stuck. Four
    // pictures from a list of 64, across 300 pairs, should touch most of the list.
    const seen = new Set<string>();
    for (let index = 0; index < 300; index += 1) {
      const other = identityFromSeed('d', new Uint8Array(32).fill((index % 250) + 4));
      if (bytesToHex(other.publicKey) === patientHex) continue;
      for (const item of confirmationCode(patient.publicKey, other.publicKey).emoji) seen.add(item);
    }
    expect(seen.size).toBeGreaterThan(CONFIRMATION_EMOJI.length / 2);
  });
});

describe('the picture set', () => {
  it('is sixty-four, so an index is six bits with no modulo bias', () => {
    expect(CONFIRMATION_EMOJI).toHaveLength(64);
    expect(256 % CONFIRMATION_EMOJI.length).toBe(0);
  });

  it('has no duplicates, which would make two positions indistinguishable', () => {
    expect(new Set(CONFIRMATION_EMOJI).size).toBe(CONFIRMATION_EMOJI.length);
  });

  it('contains nothing clinical', () => {
    // This screen appears at the moment somebody decides to share a medical record. A picture
    // that looks like a symbol of the thing being shared invites a reading that is not there
    // (ADR-09 §B).
    for (const forbidden of ['pill', 'syringe', 'blood', 'heart', 'hospital', 'doctor', 'cross']) {
      expect(CONFIRMATION_EMOJI).not.toContain(forbidden);
    }
  });
});

describe('a pairing between two people, in three messages (ADR-18 §4.5)', () => {
  const daughterHex = bytesToHex(daughter.publicKey);
  type Step = 'invite' | 'reply' | 'reveal';

  /** The whole exchange as the two phones run it, through the strings a chat would carry. */
  function exchange(carry: (text: string, step: Step) => string = (text) => text) {
    const inviterNonce = createPairingNonce();
    const invite = carry(
      encodePairingMessage({
        kind: 'invite',
        peer: patientHex,
        name: 'Aama',
        commitment: pairingCommitment(patientHex, inviterNonce),
      }),
      'invite',
    );
    const heard = decodePairingMessage(invite);
    if (heard?.kind !== 'invite') throw new Error('not an invite');
    const joinerNonce = createPairingNonce();
    const reply = carry(
      encodePairingMessage({
        kind: 'reply',
        peer: daughterHex,
        nonce: joinerNonce,
        commitment: heard.commitment,
      }),
      'reply',
    );
    const answered = decodePairingMessage(reply);
    if (answered?.kind !== 'reply') throw new Error('not a reply');
    const onInviter = pairingConfirmation({
      inviter: patientHex,
      joiner: answered.peer,
      inviterNonce,
      joinerNonce: answered.nonce,
    });
    const reveal = carry(encodePairingMessage({ kind: 'reveal', nonce: inviterNonce }), 'reveal');
    const revealed = decodePairingMessage(reveal);
    if (revealed?.kind !== 'reveal') throw new Error('not a reveal');
    const opened = opensCommitment(heard.peer, heard.commitment, revealed.nonce);
    const onJoiner = opened
      ? pairingConfirmation({
          inviter: heard.peer,
          joiner: daughterHex,
          inviterNonce: revealed.nonce,
          joinerNonce,
        })
      : null;
    return { onInviter, onJoiner, opened };
  }

  it('shows the same code on both phones when nothing in the middle changed anything', () => {
    const { onInviter, onJoiner, opened } = exchange();
    expect(opened).toBe(true);
    expect(onJoiner).toEqual(onInviter);
  });

  it('round-trips every kind, and the clinic desk still reads a key and a name out of three', () => {
    const nonce = createPairingNonce();
    const commitment = pairingCommitment(patientHex, nonce);
    const invite = encodePairingMessage({ kind: 'invite', peer: patientHex, name: 'Aama', commitment });
    const reply = encodePairingMessage({ kind: 'reply', peer: daughterHex, nonce, commitment });
    const reveal = encodePairingMessage({ kind: 'reveal', nonce });
    expect(decodePairingMessage(invite)).toEqual({ kind: 'invite', peer: patientHex, name: 'Aama', commitment });
    expect(decodePairingMessage(reply)).toEqual({ kind: 'reply', peer: daughterHex, nonce, commitment });
    expect(decodePairingMessage(reveal)).toEqual({ kind: 'reveal', nonce });
    expect(decodePairingMessage(encodePairingInvite({ peer: patientHex, name: 'Aama' }))).toEqual({
      kind: 'identity',
      peer: patientHex,
      name: 'Aama',
    });
    expect(decodePairingInvite(invite)).toEqual({ peer: patientHex, name: 'Aama' });
    // A reply is never an invite: a caregiver's reply pasted at a desk starts nothing (fourth review
    // of PR #643).
    expect(decodePairingInvite(reply)).toBeNull();
    expect(decodePairingInvite(reveal)).toBeNull();
    // A reveal is short: about forty characters with the prefix.
    expect(reveal.length).toBeLessThan(PAIRING_URI_PREFIX.length + 30);
  });

  it('refuses a reveal that does not open the invite’s commitment', () => {
    const nonce = createPairingNonce();
    const commitment = pairingCommitment(patientHex, nonce);
    expect(opensCommitment(patientHex, commitment, nonce)).toBe(true);
    expect(opensCommitment(patientHex, commitment, createPairingNonce())).toBe(false);
    // Bound to the inviter's key: the same nonce under another key opens nothing.
    expect(opensCommitment(daughterHex, commitment, nonce)).toBe(false);
  });

  it('gives a substitution in the middle no way to steer one code towards the other', () => {
    // The attacker swaps each key for one of its own. To the joiner it must send an invite, and
    // so a commitment, before it has seen the joiner's nonce; to the inviter it must send a reply,
    // and so a nonce, before the inviter's has been revealed. Then it must open its commitment.
    const mallory = bytesToHex(identityFromSeed('device-mallory', new Uint8Array(32).fill(9)).publicKey);
    const towardsJoiner = createPairingNonce();
    const towardsInviter = createPairingNonce();
    let intercepted = '';
    const result = exchange((text, step) => {
      if (step === 'invite') {
        intercepted = (decodePairingMessage(text) as { commitment: string }).commitment;
        const commitment = pairingCommitment(mallory, towardsJoiner);
        return encodePairingMessage({ kind: 'invite', peer: mallory, name: 'Aama', commitment });
      }
      if (step === 'reply') {
        // Bound to the inviter's own invite, which it intercepted on the way to the joiner.
        return encodePairingMessage({
          kind: 'reply',
          peer: mallory,
          nonce: towardsInviter,
          commitment: intercepted,
        });
      }
      // Only its own committed nonce opens what the joiner holds.
      return encodePairingMessage({ kind: 'reveal', nonce: towardsJoiner });
    });
    expect(result.opened).toBe(true);
    // Both codes are fixed by nonces chosen before the attacker saw what they would be paired
    // with, so they agree only by chance: one time in 2^44 on the pictures and digits together.
    expect(result.onJoiner).not.toEqual(result.onInviter);
  });

  it('is not the code the keys alone give, and depends on the roles and on both nonces', () => {
    const a = createPairingNonce();
    const b = createPairingNonce();
    const code = pairingConfirmation({ inviter: patientHex, joiner: daughterHex, inviterNonce: a, joinerNonce: b });
    expect(code).not.toEqual(confirmationCode(patientHex, daughterHex));
    expect(code).not.toEqual(
      pairingConfirmation({ inviter: daughterHex, joiner: patientHex, inviterNonce: a, joinerNonce: b }),
    );
    expect(code).not.toEqual(
      pairingConfirmation({ inviter: patientHex, joiner: daughterHex, inviterNonce: b, joinerNonce: a }),
    );
    expect(() =>
      pairingConfirmation({ inviter: patientHex, joiner: patientHex, inviterNonce: a, joinerNonce: b }),
    ).toThrow(RangeError);
  });

  it('refuses a reveal whose length is wrong, rather than reading a short nonce', () => {
    const reveal = encodePairingMessage({ kind: 'reveal', nonce: createPairingNonce() });
    expect(decodePairingMessage(reveal.slice(0, -3))).toBeNull();
    expect(() => encodePairingMessage({ kind: 'reveal', nonce: 'ab' })).toThrow(TypeError);
  });
});
