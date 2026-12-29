import { describe, expect, it } from 'vitest';

import { makeEntries } from './fixtures.ts';
import { concatBytes, fromUtf8 } from '../src/deps.ts';
import { identityFromSeed } from '../src/identity.ts';
import {
  addressOf,
  createMemoryMailbox,
  MAILBOX_ROTATION_DAYS,
  mailboxKey,
  mailboxLabel,
  mailboxLabelsHeld,
  mailboxLabelsToOpen,
  MAILBOX_HOLD_MS,
  openFromMailbox,
  rememberPublished,
  sealForMailbox,
} from '../src/mailbox.ts';
import { MESSAGE_TYPE, syncEntrySchema, type Message } from '../src/messages.ts';
import { glucoseBandView } from './health-views.ts';
import { createMemoryStore } from '../src/store.ts';

/**
 * The daughter in Pokhara, asleep.
 *
 * ADR-14 §Context's third requirement — *"Something must hold ciphertext while both are
 * offline"* — is the one the live session cannot satisfy, and these are the tests of the
 * second mode that can. What they check is what a founder would have to promise a patient
 * about the mirror: it holds her week, it cannot read it, and it does not need to be trusted
 * for either of those to be true.
 */

const patient = identityFromSeed('device-patient', new Uint8Array(32).fill(1));
const daughter = identityFromSeed('device-daughter', new Uint8Array(32).fill(2));
const stranger = identityFromSeed('device-stranger', new Uint8Array(32).fill(9));

async function collect(blob: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const part of blob) parts.push(part);
  return concatBytes(parts);
}

async function* one(...messages: readonly Message[]): AsyncIterable<Message> {
  for (const message of messages) yield message;
}

describe('a mailbox left with a mirror', () => {
  it('reaches the recipient, projected, when she next has signal', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 12 });
    const view = glucoseBandView({ lowMgdl: 80, highMgdl: 180 });
    const projected = rows.map((row) => view.project(row)!).filter(Boolean);

    const mirror = createMemoryMailbox();
    const blob = await collect(
      sealForMailbox(
        patient,
        addressOf(daughter),
        one({
          type: MESSAGE_TYPE.batch,
          body: { deviceId: patient.deviceId, after: null, rows: projected },
        }),
        'session-while-she-slept',
      ),
    );
    await mirror.deposit(blob);
    expect(mirror.held()).toBe(1);

    // She wakes up, dials the mirror, and applies what it was holding — the same merge.
    const store = createMemoryStore();
    const waiting = await mirror.collect();
    for (const item of waiting) {
      const delivery = await openFromMailbox(daughter, one0(item.blob));
      expect(delivery.senderIdentityKey).toStrictEqual(patient.publicKey);
      for await (const message of delivery.messages) {
        if (message.type !== MESSAGE_TYPE.batch) continue;
        // The same row-by-row parse the session does: mail from a mirror is no more trusted
        // than a live peer, and rather less, since anyone could have deposited it.
        await store.applyRows(message.body.rows.map((row) => syncEntrySchema.parse(row)));
      }
    }

    expect(store.rows.size).toBe(12);
    expect([...store.rows.values()].every((row) => row.kind === 'view:glucose_band')).toBe(true);

    // Purged only once the frames are in the database, so a phone that dies mid-drain
    // re-collects rather than losing the mail (see `mailbox.ts`).
    await mirror.purgeCollected(waiting.map((item) => item.receipt));
    expect(mirror.held()).toBe(0);
  });

  it('is opaque to the mirror and to anyone else holding it', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 4 });
    const blob = await collect(
      sealForMailbox(
        patient,
        addressOf(daughter),
        one({ type: MESSAGE_TYPE.batch, body: { deviceId: patient.deviceId, after: null, rows } }),
        'session-opaque',
      ),
    );

    const asText = fromUtf8(blob);
    expect(asText).not.toContain('glucose');
    // The value as the plaintext row would carry it. A bare "125" is three characters random
    // ciphertext produces by chance about once in 1,500 runs, which made this test flaky
    // without saying anything about the seal.
    for (const row of rows) {
      expect(asText).not.toContain(`"glucoseMgdl":${row.glucoseMgdl}`);
    }

    // A stranger who intercepts the blob has the sender's name and nothing else. Since
    // 2026-10-24 the hello names the key it was sealed to, so a stranger holding no such key is
    // refused at the handshake rather than at the first frame.
    await expect(openFromMailbox(stranger, one0(blob))).rejects.toThrow(/no longer opens with/);
  });

  it('gives the same mailbox key after a restore onto new hardware', () => {
    const restored = identityFromSeed('device-daughter', new Uint8Array(32).fill(2));
    expect(mailboxKey(restored).publicKey).toStrictEqual(mailboxKey(daughter).publicKey);
    // And a different label is a different key, which is what rotation will use.
    expect(mailboxKey(daughter, 'mailbox/v2').publicKey).not.toStrictEqual(
      mailboxKey(daughter).publicKey,
    );
  });

  it('refuses to seal to a mailbox key the identity has not signed', async () => {
    const forged = { ...addressOf(daughter), mailboxKey: mailboxKey(stranger).publicKey };
    await expect(collect(sealForMailbox(patient, forged, one(), 'session-forged'))).rejects.toThrow(
      /not certified/,
    );
  });
});

/** A blob as a stream of one chunk. */
async function* one0(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  yield bytes;
}

describe('the mailbox key turns (founder, 2026-10-24; ADR-16 §Open questions)', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const PERIOD = MAILBOX_ROTATION_DAYS * DAY;
  const T = 700 * PERIOD + 10 * DAY;
  const hello: Message = { type: MESSAGE_TYPE.done } as Message;
  const sealTo = async (label: string) =>
    collect(sealForMailbox(patient, addressOf(daughter, label), one(hello), 'turn'));

  it('every 30 days, and at every share the account ends', () => {
    expect(mailboxLabel(T, 0)).toBe('mailbox/v1/p700/r0');
    expect(mailboxLabel(T + 19 * DAY, 0)).toBe('mailbox/v1/p700/r0');
    expect(mailboxLabel(T + 20 * DAY, 0)).toBe('mailbox/v1/p701/r0');
    expect(mailboxLabel(T, 1)).toBe('mailbox/v1/p700/r1');
    const keys = [mailboxLabel(T, 0), mailboxLabel(T, 1), mailboxLabel(T + PERIOD, 0)].map(
      (label) => Buffer.from(mailboxKey(daughter, label).publicKey).toString('hex'),
    );
    expect(new Set(keys).size).toBe(3);
  });

  it('is the same key on a restored phone, because it is derived', () => {
    const restored = identityFromSeed('device-daughter', new Uint8Array(32).fill(2));
    expect(mailboxKey(restored, mailboxLabel(T, 2)).publicKey).toEqual(
      mailboxKey(daughter, mailboxLabel(T, 2)).publicKey,
    );
  });

  it('holds every key current within the window, and the original', () => {
    const revokedAt = [T - 5 * DAY];
    const held = mailboxLabelsHeld(T, revokedAt, 31 * DAY);
    // Back across one period boundary and one revocation, then the unrotated key.
    expect(held).toEqual([
      'mailbox/v1/p700/r1',
      'mailbox/v1/p700/r0',
      'mailbox/v1/p699/r0',
      'mailbox/v1',
    ]);
  });

  it('opens a blob sealed to any key it holds, and refuses one sealed to a key it let go', async () => {
    const held = mailboxLabelsHeld(T, [], 31 * DAY);
    for (const label of ['mailbox/v1/p700/r0', 'mailbox/v1/p699/r0']) {
      const delivery = await openFromMailbox(daughter, one0(await sealTo(label)), held);
      for await (const message of delivery.messages) expect(message.type).toBe(MESSAGE_TYPE.done);
    }
    await expect(
      openFromMailbox(daughter, one0(await sealTo('mailbox/v1/p690/r0')), held),
    ).rejects.toThrow(/no longer opens with/);
  });

  it('remembers the last two labels it published, so a run that publishes first still opens what waited', async () => {
    const away = mailboxLabel(T - 60 * DAY, 0);
    const back = mailboxLabel(T, 0);
    // The run publishes the new label before it collects.
    const remembered = rememberPublished(rememberPublished([], away), back);
    expect(remembered).toEqual([back, away]);
    expect(mailboxLabelsHeld(T, [], MAILBOX_HOLD_MS)).not.toContain(away);
    const held = mailboxLabelsToOpen(T, [], remembered);
    const delivery = await openFromMailbox(daughter, one0(await sealTo(away)), held);
    for await (const message of delivery.messages) expect(message.type).toBe(MESSAGE_TYPE.done);
    // Publishing the same label again keeps the one before; anything not a label is dropped.
    expect(rememberPublished(remembered, back)).toEqual([back, away]);
    expect(rememberPublished([42, 'elsewhere', away], back)).toEqual([back, away]);
  });

  it('holds the key a clock running ahead has already turned to, when asked to', () => {
    const boundary = 701 * PERIOD;
    const justBefore = boundary - 60 * 1000;
    expect(mailboxLabelsToOpen(justBefore, [], [])).not.toContain('mailbox/v1/p701/r0');
    expect(mailboxLabelsToOpen(justBefore, [], [], DAY)[0]).toBe('mailbox/v1/p701/r0');
    expect(mailboxLabelsToOpen(justBefore, [], [], DAY)).toContain('mailbox/v1/p700/r0');
  });

  it('still opens what a build from before rotation sealed to the original key', async () => {
    const delivery = await openFromMailbox(
      daughter,
      one0(await sealTo('mailbox/v1')),
      mailboxLabelsHeld(T, [], 31 * DAY),
    );
    for await (const message of delivery.messages) expect(message.type).toBe(MESSAGE_TYPE.done);
  });
});
