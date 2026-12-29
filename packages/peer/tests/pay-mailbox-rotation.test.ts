import { readFileSync, writeFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  bytesToHex,
  concatBytes,
  hkdfSha256,
  sha256,
  toBase64,
  utf8,
  x25519,
} from '../src/deps.ts';
import { signDirectoryRecord } from '../src/directory.ts';
import { identityFromSeed, signHello } from '../src/identity.ts';
import {
  MAILBOX_HOLD_MS,
  addressOf,
  mailboxKey,
  mailboxLabel,
  mailboxLabelsToOpen,
  openFromMailbox,
  rememberPublished,
  type MailboxAddress,
} from '../src/mailbox.ts';
import { MESSAGE_TYPE, type Message } from '../src/messages.ts';
import { encodeHandshake, frameHandshake, sealMessages } from '../src/wire.ts';

/**
 * **SOMA's mailbox key, rotated as TApp's is** (ADR-16 §Open questions, founder 2026-10-24; the
 * payments' way back, ADR-28 §11, Pay 29a). A SOMA persona's pay identity and each of its
 * relationship keys publish the key of the 30-day period they publish in, under the label
 * `mailboxLabel(at, 0)` (a SOMA persona ends no shares, so its revocations are none), remember the
 * last two labels they published (`rememberPublished`), and open a frame sealed to any label
 * `mailboxLabelsToOpen` gives.
 *
 * `pay-mailbox-rotation-vectors-v1.json` holds the labels at several moments, the keys under them,
 * a record published under a rotated key, and frames sealed to the current key and to the one
 * before. This file checks each against this package's own code and rewrites the file when
 * `WRITE_PAY_ROTATION_VECTORS=1`. SOMA's kernel (`pay_status.rs`) reads the same file.
 */

const FILE = new URL('../src/pay-mailbox-rotation-vectors-v1.json', import.meta.url);
const DAY_MS = 86_400_000;
const fill = (byte: number, length = 32) => new Uint8Array(length).fill(byte);

/** `sealForMailbox` with the ephemeral key and nonce base given, so the bytes are fixed. */
async function sealFixed(
  identity: ReturnType<typeof identityFromSeed>,
  to: MailboxAddress,
  messages: readonly Message[],
  sessionId: string,
  ephemeralSecret: Uint8Array,
  nonceBase: Uint8Array,
): Promise<Uint8Array> {
  const ephemeral = x25519.getPublicKey(ephemeralSecret);
  const sealedTo = `${sessionId.slice(0, 46)}~k${bytesToHex(sha256(to.mailboxKey)).slice(0, 16)}`;
  const hello = encodeHandshake({
    sessionId: sealedTo,
    role: 'initiator',
    half: {
      identityKey: identity.publicKey,
      ephemeralKey: ephemeral,
      nonceBase,
      signature: signHello(identity, sealedTo, ephemeral, nonceBase),
    },
  });
  const transcript = sha256(concatBytes([hello, to.mailboxKey]));
  const key = hkdfSha256(
    x25519.getSharedSecret(ephemeralSecret, to.mailboxKey),
    transcript,
    utf8('tapp-peer/mailbox/v1'),
    32,
  );
  const parts: Uint8Array[] = [frameHandshake(hello)];
  for await (const part of sealMessages(
    key,
    nonceBase,
    transcript,
    (async function* () {
      yield* messages;
    })(),
  ))
    parts.push(part);
  return concatBytes(parts);
}

const batch = (rows: readonly unknown[]): Message[] => [
  { type: MESSAGE_TYPE.batch, body: { deviceId: 'pay-bridge', after: null, rows: [...rows] } as never },
  { type: MESSAGE_TYPE.done },
];

/** Moments that matter: inside a period, a day after it turns, past the hold, far past it. */
const PERIOD_MS = 30 * DAY_MS;
const BOUNDARY = 20_760 * DAY_MS; // the start of period 692
const MOMENTS = [
  BOUNDARY - 5 * DAY_MS,
  BOUNDARY,
  BOUNDARY + DAY_MS,
  BOUNDARY + MAILBOX_HOLD_MS - DAY_MS,
  BOUNDARY + MAILBOX_HOLD_MS + DAY_MS,
  BOUNDARY + 3 * PERIOD_MS,
];

async function build() {
  const poster = identityFromSeed('soma-poster', fill(0x71));
  const bridge = identityFromSeed('pay-bridge', fill(0x72));
  const earlier = mailboxLabel(BOUNDARY - DAY_MS, 0);
  const current = mailboxLabel(BOUNDARY + DAY_MS, 0);

  // What she remembers having published: the label before, then the current one.
  const published = rememberPublished(rememberPublished([], earlier), current);
  const labels = MOMENTS.map((now) => ({
    now,
    label: mailboxLabel(now, 0),
    toOpen: mailboxLabelsToOpen(now, [], published),
  }));
  const keys = [...new Set([earlier, current, 'mailbox/v1'])].map((label) => {
    const key = mailboxKey(poster, label);
    return {
      label,
      secret: bytesToHex(key.secretKey),
      public: toBase64(key.publicKey),
      certificate: toBase64(key.certificate),
      fingerprint: bytesToHex(sha256(key.publicKey)).slice(0, 16),
    };
  });

  const address = addressOf(poster, current);
  const record = signDirectoryRecord(poster, {
    mailboxKey: toBase64(address.mailboxKey),
    mailboxCertificate: toBase64(address.certificate),
    endpoint: null,
    deposits: [bytesToHex(bridge.publicKey)],
    groups: {},
    updatedAt: new Date(BOUNDARY + DAY_MS).toISOString(),
  });

  const row = { id: '01KR0000000000000000000020', kind: 'pay:status' };
  const toCurrent = await sealFixed(bridge, address, batch([row]), 'bridge-current', fill(0x73), fill(0x74, 16));
  const toEarlier = await sealFixed(bridge, addressOf(poster, earlier), batch([row]), 'bridge-earlier', fill(0x75), fill(0x76, 16));

  return {
    note: 'Written by packages/peer/src/pay-mailbox-rotation.test.ts (WRITE_PAY_ROTATION_VECTORS=1) from this package’s own code; SOMA’s kernel (pay_status.rs) must reproduce every label, key and record, and open both frames. Fixed seeds: poster 0x71, bridge 0x72; frames sealed with ephemeral 0x73/0x75 and nonce base 0x74/0x76.',
    posterSeed: bytesToHex(fill(0x71)),
    bridge: bytesToHex(bridge.publicKey),
    holdMs: MAILBOX_HOLD_MS,
    published,
    labels,
    keys,
    record,
    frames: { current: toBase64(toCurrent), earlier: toBase64(toEarlier), row },
  };
}

describe('SOMA’s rotated mailbox key, as this package makes it', () => {
  it('matches the vectors file (WRITE_PAY_ROTATION_VECTORS=1 rewrites it)', async () => {
    const built = await build();
    if (process.env.WRITE_PAY_ROTATION_VECTORS === '1') writeFileSync(FILE, `${JSON.stringify(built, null, 2)}\n`);
    expect(JSON.parse(readFileSync(FILE, 'utf8'))).toEqual(JSON.parse(JSON.stringify(built)));
  });

  it('opens a frame sealed to the current key and to the one before, and not past the hold', async () => {
    const built = await build();
    const poster = identityFromSeed('soma-poster', fill(0x71));
    const open = async (frame: string, labels: readonly string[]) => {
      const delivery = await openFromMailbox(
        poster,
        (async function* () {
          yield Buffer.from(frame, 'base64');
        })(),
        labels,
      );
      for await (const message of delivery.messages) void message;
      return true;
    };
    const atBoundary = built.labels[2]!.toOpen;
    await expect(open(built.frames.current, atBoundary)).resolves.toBe(true);
    await expect(open(built.frames.earlier, atBoundary)).resolves.toBe(true);
    // Far past the hold, and with neither remembered, the earlier key is no longer held.
    const later = mailboxLabelsToOpen(MOMENTS[5]!, [], []);
    await expect(open(built.frames.earlier, later)).rejects.toThrow(/no longer opens with/);
  });
});
