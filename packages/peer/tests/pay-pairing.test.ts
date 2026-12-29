import { describe, expect, it } from 'vitest';

import { bytesToHex, ed25519, hexToBytes } from '../src/deps.ts';
import { identityFromSeed } from '../src/identity.ts';
import { nostrPublicKey } from '../src/nostr.ts';
import { decodePairingMessage, encodePairingMessage } from '../src/pairing.ts';
import vectors from '../src/pay-pairing-vectors-v1.json';
import {
  TAPP_PAY_SALT,
  caregiverRelationshipId,
  decodePayPairingMessage,
  encodePayPairingMessage,
  opensPayCommitment,
  payCommitment,
  payConfirmation,
  relationshipKey,
  relationshipSecret,
  signPayKey,
  verifyPayKey,
} from '../src/pay-pairing.ts';

describe('the payer pairing, against the vectors from Node crypto', () => {
  for (const v of vectors.vectors) {
    it(v.about, () => {
      const actor = relationshipKey(
        relationshipSecret(hexToBytes(v.actorSeed), v.actorSalt, v.relationship),
      );
      const payer = relationshipKey(
        relationshipSecret(hexToBytes(v.payerSeed), v.payerSalt, v.relationship),
      );
      expect(actor).toBe(v.actor);
      expect(payer).toBe(v.payer);
      expect(payCommitment(actor, v.relationship, v.actorNonce)).toBe(v.commitment);
      expect(
        encodePayPairingMessage({
          kind: 'pay-invite',
          actor,
          relationship: v.relationship,
          commitment: v.commitment,
          name: v.actorName,
        }),
      ).toBe(v.invite);
      expect(
        encodePayPairingMessage({
          kind: 'pay-reply',
          payer,
          relationship: v.relationship,
          nonce: v.payerNonce,
          name: v.payerName,
        }),
      ).toBe(v.reply);
      expect(
        encodePayPairingMessage({
          kind: 'pay-reveal',
          relationship: v.relationship,
          nonce: v.actorNonce,
        }),
      ).toBe(v.reveal);
      expect(
        payConfirmation({
          actor,
          payer,
          relationship: v.relationship,
          actorNonce: v.actorNonce,
          payerNonce: v.payerNonce,
        }),
      ).toEqual({ digits: v.digits });
    });
  }

  it('derives the caregiver relationship id as Node does, in either order', () => {
    for (const c of vectors.caregiver) {
      expect(caregiverRelationshipId(c.a, c.b)).toBe(c.relationship);
      expect(caregiverRelationshipId(c.b, c.a)).toBe(c.relationship);
    }
  });
});

/** Both phones' halves of one pairing, from the strings alone. */
function pair(v: (typeof vectors.vectors)[number], tamper?: { reply?: string }) {
  // The actor's phone writes the invite; the payer's phone reads it and replies.
  const invite = decodePayPairingMessage(v.invite);
  if (invite?.kind !== 'pay-invite') throw new Error('setup');
  const payerSecret = relationshipSecret(hexToBytes(v.payerSeed), v.payerSalt, invite.relationship);
  const replyText =
    tamper?.reply ??
    encodePayPairingMessage({
      kind: 'pay-reply',
      payer: relationshipKey(payerSecret),
      relationship: invite.relationship,
      nonce: v.payerNonce,
      name: v.payerName,
    });
  // The actor reads the reply, shows her code, and reveals her nonce.
  const reply = decodePayPairingMessage(replyText);
  if (reply?.kind !== 'pay-reply') throw new Error('setup');
  const actorCode = payConfirmation({
    actor: v.actor,
    payer: reply.payer,
    relationship: v.relationship,
    actorNonce: v.actorNonce,
    payerNonce: reply.nonce,
  });
  const reveal = decodePayPairingMessage(v.reveal);
  if (reveal?.kind !== 'pay-reveal') throw new Error('setup');
  // The payer checks the reveal opens the commitment, then shows his code.
  const opens = opensPayCommitment(invite, reveal);
  const payerCode = payConfirmation({
    actor: invite.actor,
    payer: relationshipKey(payerSecret),
    relationship: invite.relationship,
    actorNonce: reveal.nonce,
    payerNonce: v.payerNonce,
  });
  return { opens, actorCode, payerCode };
}

describe('two phones pairing for one payment relationship', () => {
  const v = vectors.vectors[0]!;

  it('show the same code on both sides', () => {
    const { opens, actorCode, payerCode } = pair(v);
    expect(opens).toBe(true);
    expect(actorCode).toEqual(payerCode);
  });

  it('show different codes when someone in the chat substitutes the payer key', () => {
    const forged = encodePayPairingMessage({
      kind: 'pay-reply',
      payer: relationshipKey(new Uint8Array(32).fill(9)),
      relationship: v.relationship,
      nonce: v.payerNonce,
      name: v.payerName,
    });
    const { actorCode, payerCode } = pair(v, { reply: forged });
    expect(actorCode).not.toEqual(payerCode);
  });

  it('refuse a reveal that does not open the commitment, or belongs to another relationship', () => {
    const invite = decodePayPairingMessage(v.invite);
    if (invite?.kind !== 'pay-invite') throw new Error('setup');
    expect(
      opensPayCommitment(invite, {
        kind: 'pay-reveal',
        relationship: v.relationship,
        nonce: '0c'.repeat(16),
      }),
    ).toBe(false);
    expect(
      opensPayCommitment(invite, {
        kind: 'pay-reveal',
        relationship: 'ff'.repeat(16),
        nonce: v.actorNonce,
      }),
    ).toBe(false);
  });
});

describe('a payment invite is never a caregiver pairing', () => {
  const v = vectors.vectors[0]!;

  it('is refused by the caregiver reader, message by message', () => {
    for (const text of [v.invite, v.reply, v.reveal]) expect(decodePairingMessage(text)).toBeNull();
  });

  it('refuses every caregiver message in turn', () => {
    const caregiver = encodePairingMessage({
      kind: 'invite',
      peer: v.actor,
      name: 'Ama',
      commitment: v.commitment,
    });
    expect(decodePayPairingMessage(caregiver)).toBeNull();
    expect(
      decodePayPairingMessage(encodePairingMessage({ kind: 'reveal', nonce: v.actorNonce })),
    ).toBeNull();
  });

  it('refuses a truncated paste, and reads one with a newline and a capital letter', () => {
    expect(decodePayPairingMessage(v.invite.slice(0, -3))).toBeNull();
    const mangled = `T${v.invite.slice(1, 30)}\n${v.invite.slice(30)}`;
    expect(decodePayPairingMessage(mangled)).toMatchObject({ kind: 'pay-invite', name: 'Ama' });
  });
});

describe('the relationship key', () => {
  it('differs from every other key the same seed gives an app', () => {
    const seed = new Uint8Array(32).fill(1);
    const identity = identityFromSeed('device-1', seed);
    const relationship = relationshipKey(relationshipSecret(seed, TAPP_PAY_SALT, '00'.repeat(16)));
    const other = relationshipKey(relationshipSecret(seed, TAPP_PAY_SALT, '01'.repeat(16)));
    const keys = [bytesToHex(identity.publicKey), nostrPublicKey(identity), other];
    for (const key of keys) expect(relationship).not.toBe(key);
  });

  it('differs between apps for the same seed, since each app has its own salt', () => {
    const seed = new Uint8Array(32).fill(1);
    expect(relationshipKey(relationshipSecret(seed, TAPP_PAY_SALT, '00'.repeat(16)))).not.toBe(
      relationshipKey(relationshipSecret(seed, 'cosys-public/pay/v1', '00'.repeat(16))),
    );
  });
});

describe('a payer who is already her caregiver', () => {
  it('hands over his relationship key signed by the identity she confirmed, and nothing else verifies', () => {
    const his = new Uint8Array(32).fill(5);
    const hers = new Uint8Array(32).fill(6);
    const hisIdentity = bytesToHex(ed25519.getPublicKey(his));
    const relationship = caregiverRelationshipId(
      hisIdentity,
      bytesToHex(ed25519.getPublicKey(hers)),
    );
    const payer = relationshipKey(relationshipSecret(his, TAPP_PAY_SALT, relationship));
    const signature = signPayKey(relationship, payer, his);
    expect(verifyPayKey(relationship, payer, signature, hisIdentity)).toBe(true);
    expect(
      verifyPayKey(
        relationship,
        relationshipKey(new Uint8Array(32).fill(7)),
        signature,
        hisIdentity,
      ),
    ).toBe(false);
    expect(
      verifyPayKey(relationship, payer, signPayKey(relationship, payer, hers), hisIdentity),
    ).toBe(false);
  });
});
