import { bytesToHex } from '@cosys/crypto';
import {
  addressOf,
  bridgePairingAssertion,
  createMemoryMailbox,
  identityFromSeed,
  MESSAGE_TYPE,
  sealForMailbox,
  signAssertion,
  type DeviceIdentity,
  type Message,
  type SyncEntry,
} from '@cosys/peer';
import { describe, expect, it } from 'vitest';

import { acceptPairings, collectInbound, offerPairing } from '../src/pairing.ts';
import { createMemoryState } from '../src/state.ts';

/** Pairing a patient with a bridge as one foreign subject (ADR-22 §6; PLAN M19-3). */

const bridge = identityFromSeed('bridge-1', new Uint8Array(32).fill(5));
const BRIDGE = bytesToHex(bridge.publicKey);
const patient = identityFromSeed('patient-phone', new Uint8Array(32).fill(6));
const PATIENT = bytesToHex(patient.publicKey);
const stranger = identityFromSeed('stranger-phone', new Uint8Array(32).fill(7));
const NOW = Date.parse('2026-10-22T10:00:00+05:45');
const SUBJECT = 'fhir:Patient/lab-17';
let sequence = 0;

function pairingRow(
  by: DeviceIdentity,
  code: string,
  subject = SUBJECT,
  bridgeKey = BRIDGE,
): SyncEntry {
  sequence += 1;
  return signAssertion(
    {
      id: `01J00000000000000000000${String(sequence).padStart(3, '0')}`,
      deviceId: by.deviceId,
      occurredAt: '2026-10-22T09:59:00+05:45',
      recordedAt: '2026-10-22T09:59:00+05:45',
    },
    bridgePairingAssertion({ bridgeKey, subject, code, validFrom: '2026-10-22T09:59:00+05:45' }),
    by.secretKey,
  );
}

describe('pairing a subject', () => {
  it('pairs the signer when the code was offered for that subject, once', async () => {
    const state = createMemoryState();
    const code = await offerPairing({
      bridgeKey: BRIDGE,
      subject: SUBJECT,
      state,
      expiresAt: NOW + 86_400_000,
    });
    const row = pairingRow(patient, code);
    expect(await acceptPairings({ rows: [row], bridgeKey: BRIDGE, state, now: NOW })).toEqual({
      paired: 1,
      unpaired: 0,
      refused: 0,
    });
    expect(await state.patientOf(SUBJECT)).toBe(PATIENT);
    // The code is spent: a second person who saw the report pairs nothing.
    const again = await acceptPairings({
      rows: [pairingRow(stranger, code)],
      bridgeKey: BRIDGE,
      state,
      now: NOW,
    });
    expect(again).toEqual({ paired: 0, unpaired: 0, refused: 1 });
    expect(await state.patientOf(SUBJECT)).toBe(PATIENT);
  });

  it('refuses a lab number with no code, the wrong code, an expired one, or one offered to another bridge', async () => {
    const state = createMemoryState();
    const code = await offerPairing({
      bridgeKey: BRIDGE,
      subject: SUBJECT,
      state,
      expiresAt: NOW + 60_000,
    });
    const guessed = pairingRow(patient, 'f'.repeat(32));
    const otherSubject = pairingRow(patient, code, 'fhir:Patient/lab-18');
    const otherBridge = pairingRow(patient, code, SUBJECT, 'c'.repeat(64));
    const report = await acceptPairings({
      rows: [guessed, otherSubject, otherBridge],
      bridgeKey: BRIDGE,
      state,
      now: NOW,
    });
    expect(report).toEqual({ paired: 0, unpaired: 0, refused: 3 });
    const late = await acceptPairings({
      rows: [pairingRow(patient, code)],
      bridgeKey: BRIDGE,
      state,
      now: NOW + 120_000,
    });
    expect(late.refused).toBe(1);
    expect(await state.patientOf(SUBJECT)).toBeUndefined();
  });

  it('ends when the patient who paired revokes it, and not when someone else tries', async () => {
    const state = createMemoryState();
    const code = await offerPairing({
      bridgeKey: BRIDGE,
      subject: SUBJECT,
      state,
      expiresAt: NOW + 86_400_000,
    });
    const paired = pairingRow(patient, code);
    await acceptPairings({ rows: [paired], bridgeKey: BRIDGE, state, now: NOW });
    const revoke = (by: DeviceIdentity) =>
      signAssertion(
        {
          id: '01J0000000000000000000R001',
          deviceId: by.deviceId,
          occurredAt: '2026-10-22T11:00:00+05:45',
          recordedAt: '2026-10-22T11:00:00+05:45',
        },
        {
          claim: 'revoked',
          refs: [{ role: 'subject', to: paired.id, kind: 'entry' }],
          validFrom: '2026-10-22T11:00:00+05:45',
        },
        by.secretKey,
      );
    expect(
      await acceptPairings({ rows: [revoke(stranger)], bridgeKey: BRIDGE, state, now: NOW }),
    ).toMatchObject({ refused: 1 });
    expect(await state.patientOf(SUBJECT)).toBe(PATIENT);
    expect(
      await acceptPairings({ rows: [revoke(patient)], bridgeKey: BRIDGE, state, now: NOW }),
    ).toMatchObject({ unpaired: 1 });
    expect(await state.patientOf(SUBJECT)).toBeUndefined();
  });
});

describe('the bridge’s own mailbox', () => {
  it('opens what patients deposited, keeps rows only from the patient who signed them, and purges once settled', async () => {
    const state = createMemoryState();
    const mailbox = createMemoryMailbox();
    const code = await offerPairing({
      bridgeKey: BRIDGE,
      subject: SUBJECT,
      state,
      expiresAt: NOW + 86_400_000,
    });
    const deposit = async (from: DeviceIdentity, rows: SyncEntry[]) => {
      const messages: Message[] = [
        { type: MESSAGE_TYPE.batch, body: { deviceId: from.deviceId, after: null, rows } },
        { type: MESSAGE_TYPE.done },
      ];
      const parts: Uint8Array[] = [];
      for await (const part of sealForMailbox(
        from,
        addressOf(bridge),
        (async function* () {
          yield* messages;
        })(),
        'test',
      ))
        parts.push(part);
      const blob = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let offset = 0;
      for (const part of parts) {
        blob.set(part, offset);
        offset += part.length;
      }
      await mailbox.deposit(blob);
    };
    // A stranger forwards the patient's signed assertion as if it were theirs.
    const row = pairingRow(patient, code);
    await deposit(stranger, [row]);
    await deposit(patient, [row]);
    const inbound = await collectInbound({ identity: bridge, mailbox, state, now: NOW });
    expect(inbound.unreadable).toBe(1);
    expect(inbound.pairing).toEqual({ paired: 1, unpaired: 0, refused: 0 });
    // Nothing is purged until the caller settles what it read (PLAN M30-8).
    expect(mailbox.held()).toBe(2);
    await inbound.settle();
    expect(mailbox.held()).toBe(0);
  });

  it('keeps a frame whose row was not settled, and collects it again next run', async () => {
    const state = createMemoryState();
    const mailbox = createMemoryMailbox();
    const code = await offerPairing({ bridgeKey: BRIDGE, subject: SUBJECT, state, expiresAt: NOW + 86_400_000 });
    const parts: Uint8Array[] = [];
    const row = pairingRow(patient, code);
    for await (const part of sealForMailbox(
      patient,
      addressOf(bridge),
      (async function* () {
        yield { type: MESSAGE_TYPE.batch, body: { deviceId: patient.deviceId, after: null, rows: [row] } } as Message;
        yield { type: MESSAGE_TYPE.done } as Message;
      })(),
      'test',
    ))
      parts.push(part);
    const blob = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let offset = 0;
    for (const part of parts) {
      blob.set(part, offset);
      offset += part.length;
    }
    await mailbox.deposit(blob);

    const first = await collectInbound({ identity: bridge, mailbox, state, now: NOW });
    expect(first.rows.map((r) => r.id)).toEqual([row.id]);
    await first.settle([row.id]);
    expect(mailbox.held()).toBe(1);

    // A run that stops before settling purges nothing either.
    const second = await collectInbound({ identity: bridge, mailbox, state, now: NOW });
    expect(second.rows.map((r) => r.id)).toEqual([row.id]);
    expect(mailbox.held()).toBe(1);

    const third = await collectInbound({ identity: bridge, mailbox, state, now: NOW });
    await third.settle();
    expect(mailbox.held()).toBe(0);
    expect(await state.patientOf(SUBJECT)).toBe(PATIENT);
  });
});

describe('the Nostr bridge’s open offer (2026-10-24; ADR-22 §5)', () => {
  const nostrOf = (who: DeviceIdentity) => `nostr:${'0'.repeat(62)}${who === patient ? '01' : '02'}`;

  it('pairs each person under their own key, once each, after the subject check', async () => {
    const state = createMemoryState();
    const code = await offerPairing({ bridgeKey: BRIDGE, subject: 'nostr:*', state, expiresAt: NOW + 86_400_000, reusable: true });
    const checked: string[] = [];
    const checkSubject = async (subject: string, who: string) => {
      checked.push(`${subject}|${who}`);
      return true;
    };
    const rows = [pairingRow(patient, code, nostrOf(patient)), pairingRow(stranger, code, nostrOf(stranger))];
    expect(await acceptPairings({ rows, bridgeKey: BRIDGE, state, now: NOW, checkSubject })).toMatchObject({ paired: 2 });
    expect(await state.patientOf(nostrOf(patient))).toBe(PATIENT);
    expect(checked).toHaveLength(2);
    // Still on offer: the code is the build's, not one person's.
    expect(await state.openOffers(NOW)).toEqual([expect.objectContaining({ reusable: true })]);
  });

  it('refuses a key its check says is not theirs, and a key somebody else already paired', async () => {
    const state = createMemoryState();
    const code = await offerPairing({ bridgeKey: BRIDGE, subject: 'nostr:*', state, expiresAt: NOW + 86_400_000, reusable: true });
    const no = async () => false;
    expect(
      await acceptPairings({ rows: [pairingRow(patient, code, nostrOf(patient))], bridgeKey: BRIDGE, state, now: NOW, checkSubject: no }),
    ).toMatchObject({ paired: 0, refused: 1 });
    const yes = async () => true;
    await acceptPairings({ rows: [pairingRow(patient, code, nostrOf(patient))], bridgeKey: BRIDGE, state, now: NOW, checkSubject: yes });
    expect(
      await acceptPairings({ rows: [pairingRow(stranger, code, nostrOf(patient))], bridgeKey: BRIDGE, state, now: NOW, checkSubject: yes }),
    ).toMatchObject({ paired: 0, refused: 1 });
    expect(await state.patientOf(nostrOf(patient))).toBe(PATIENT);
  });

  it('opens nothing for another protocol’s subject', async () => {
    const state = createMemoryState();
    const code = await offerPairing({ bridgeKey: BRIDGE, subject: 'nostr:*', state, expiresAt: NOW + 86_400_000, reusable: true });
    expect(await acceptPairings({ rows: [pairingRow(patient, code, SUBJECT)], bridgeKey: BRIDGE, state, now: NOW })).toMatchObject({
      paired: 0,
      refused: 1,
    });
  });
});
