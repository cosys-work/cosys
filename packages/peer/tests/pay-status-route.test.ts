import { readFileSync, writeFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { mailboxDatabaseName } from '../src/couch/mailbox.ts';
import { listsDepositor, pairScope } from '../src/couch/pair.ts';
import { createProvisioningClient } from '../src/couch/provisioning.ts';
import {
  bytesToHex,
  concatBytes,
  ed25519,
  hexToBytes,
  hkdfSha256,
  sha256,
  toBase64,
  utf8,
  x25519,
} from '../src/deps.ts';
import { signDirectoryRecord, verifyDirectoryRecord } from '../src/directory.ts';
import { identityFromSeed, signHello } from '../src/identity.ts';
import { addressOf, mailboxKey, openFromMailbox, type MailboxAddress } from '../src/mailbox.ts';
import { MESSAGE_TYPE, type Message } from '../src/messages.ts';
import { payRow, signPayStatus, verifyPayStatus } from '../src/pay-rows.ts';
import { encodeHandshake, frameHandshake, sealMessages } from '../src/wire.ts';

/**
 * **The way back from a payment bridge, for SOMA's kernel** (ADR-28 §3.5, §9, §11; PLAN M31-6).
 * The bridge deposits each signed `pay:status` to the actor who sent the request, as it does to a
 * TApp phone; a SOMA poster publishes the record that lets it (her mailbox key, the bridge among
 * her depositors), collects her mailbox, checks each status against her request and the bridge
 * she sent it to, and passes it on whole to her payer under the key of their relationship, who
 * has published a record naming her.
 *
 * `pay-status-route-vectors-v1.json` holds the bytes: both records, the statuses, the bridge's
 * frame to her and hers to him (each sealed with fixed randomness), and the collect and purge
 * requests as the provisioning client signs them. This file checks each against this package's own
 * code and rewrites the file when `WRITE_PAY_STATUS_VECTORS=1`. SOMA's kernel (`pay_status.rs`)
 * reads the same file.
 */

const FILE = new URL('../src/pay-status-route-vectors-v1.json', import.meta.url);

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

const batch = (deviceId: string, rows: readonly unknown[]): Message[] => [
  { type: MESSAGE_TYPE.batch, body: { deviceId, after: null, rows: [...rows] } as never },
  { type: MESSAGE_TYPE.done },
];

const REQUEST_ID = '01KR0000000000000000000010';

async function build() {
  const poster = identityFromSeed('soma-poster', fill(0x61));
  const bridge = identityFromSeed('pay-bridge', fill(0x62));
  // The payer, under his key for this one relationship.
  const payer = identityFromSeed('soma-payer', fill(0x63));
  const posterKey = bytesToHex(poster.publicKey);
  const bridgeKey = bytesToHex(bridge.publicKey);
  const payerKey = bytesToHex(payer.publicKey);

  const recordOf = (
    who: ReturnType<typeof identityFromSeed>,
    deposits: string[],
    updatedAt: string,
  ) => {
    const address = addressOf(who);
    return signDirectoryRecord(who, {
      mailboxKey: toBase64(address.mailboxKey),
      mailboxCertificate: toBase64(address.certificate),
      endpoint: null,
      deposits,
      groups: {},
      updatedAt,
    });
  };
  const posterRecord = recordOf(poster, [bridgeKey], '2026-11-06T12:00:00.000Z');
  const payerRecord = recordOf(payer, [posterKey], '2026-11-06T12:00:00.000Z');

  const status = (id: string, body: Record<string, unknown>, at: string) =>
    signPayStatus(
      { id, requestId: REQUEST_ID, deviceId: 'pay-bridge', at, ...body } as never,
      fill(0x62),
    );
  const drafted = status(
    '01KR0000000000000000000011',
    { status: 'drafted' },
    '2026-11-06T12:01:00.000Z',
  );
  const sent = status(
    '01KR0000000000000000000012',
    {
      status: 'sent',
      rail: 'rail-wallet',
      railId: 'rail-1',
      handle: { kind: 'link', value: 'https://127.0.0.1/pay/1' },
    },
    '2026-11-06T12:05:00.000Z',
  );
  const declined = status(
    '01KR0000000000000000000013',
    { status: 'failed', rail: 'rail-wallet', reason: 'rail_refused' },
    '2026-11-06T12:06:00.000Z',
  );
  const rows = [drafted, sent, declined].map((one) =>
    payRow({ kind: 'pay:status', status: one }, one.at),
  );

  const toPoster = await sealFixed(
    bridge,
    addressOf(poster),
    batch('pay-bridge', rows.slice(0, 2)),
    'bridge-1793966700000',
    fill(0x64),
    fill(0x65, 16),
  );
  const toPayer = await sealFixed(
    poster,
    addressOf(payer),
    batch('soma-p1', [rows[1]]),
    `paystatus-${posterKey.slice(0, 8)}-1793966800000`,
    fill(0x66),
    fill(0x67, 16),
  );

  // Collect and purge, as the provisioning client asks for them.
  const scope = pairScope(poster, { recipient: poster.publicKey, depositor: bridge.publicKey });
  const asked: { path: string; body: Record<string, unknown> }[] = [];
  const client = createProvisioningClient({
    server: 'http://127.0.0.1:5999',
    fetch: (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      const path = new URL(url).pathname;
      asked.push({ path, body });
      const answer =
        path === '/challenge'
          ? { nonce: `nonce-${asked.length}` }
          : path === '/token'
            ? { token: 't' }
            : {};
      return new Response(JSON.stringify(answer), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch,
  });
  await client.token(poster, { role: 'collect', recipient: poster.publicKey, scope });
  await client.purge(poster, [{ id: 'frame-1', rev: '1-a' }], scope);

  return {
    note: 'Written by packages/peer/src/pay-status-route.test.ts (WRITE_PAY_STATUS_VECTORS=1) from this package’s own code; SOMA’s kernel (pay_status.rs) must reproduce every byte. Fixed seeds: poster 0x61, bridge 0x62, payer (his relationship key) 0x63; the bridge’s frame sealed with ephemeral 0x64 and nonce base 0x65, the poster’s with 0x66 and 0x67.',
    posterSeed: bytesToHex(fill(0x61)),
    bridgeSeed: bytesToHex(fill(0x62)),
    payerSeed: bytesToHex(fill(0x63)),
    poster: posterKey,
    bridge: bridgeKey,
    payer: payerKey,
    requestId: REQUEST_ID,
    mailbox: {
      posterSecret: bytesToHex(mailboxKey(poster).secretKey),
      posterKey: bytesToHex(mailboxKey(poster).publicKey),
      payerKey: bytesToHex(mailboxKey(payer).publicKey),
    },
    records: { poster: posterRecord, payer: payerRecord },
    statuses: [drafted, sent, declined],
    rows: rows.map((row) => JSON.stringify(row)),
    toPoster: {
      session: 'bridge-1793966700000',
      ephemeral: bytesToHex(fill(0x64)),
      nonceBase: bytesToHex(fill(0x65, 16)),
      blob: bytesToHex(toPoster),
    },
    toPayer: {
      session: `paystatus-${posterKey.slice(0, 8)}-1793966800000`,
      deviceId: 'soma-p1',
      ephemeral: bytesToHex(fill(0x66)),
      nonceBase: bytesToHex(fill(0x67, 16)),
      blob: bytesToHex(toPayer),
    },
    collect: {
      pass: bytesToHex(scope.pass),
      database: mailboxDatabaseName(poster.publicKey, scope),
      challenge: asked[0]?.body,
      token: asked[1]?.body,
      purgeChallenge: asked[2]?.body,
      purge: asked[3]?.body,
    },
  };
}

describe('the way back from a payment bridge, as SOMA’s kernel takes it', () => {
  it('matches the vectors this package’s code writes', async () => {
    const built = await build();
    if (process.env.WRITE_PAY_STATUS_VECTORS === '1')
      writeFileSync(FILE, `${JSON.stringify(built, null, 2)}\n`);
    const held = JSON.parse(readFileSync(FILE, 'utf8')) as unknown;
    expect(held).toEqual(JSON.parse(JSON.stringify(built)));
  });

  it('publishes records the directory and the bridge believe', async () => {
    const built = await build();
    expect(verifyDirectoryRecord(built.records.poster)).toBe(true);
    expect(verifyDirectoryRecord(built.records.payer)).toBe(true);
    // The bridge finds itself on her record, and nobody reading the record finds the bridge.
    const bridge = identityFromSeed('pay-bridge', fill(0x62));
    expect(listsDepositor(bridge, built.records.poster.record)).toBe(true);
    expect(JSON.stringify(built.records.poster)).not.toContain(built.bridge);
    expect(built.records.poster.record.mailboxKey).toBe(
      toBase64(hexToBytes(built.mailbox.posterKey)),
    );
  });

  it('opens each frame as its recipient does, and each status holds against the request', async () => {
    const built = await build();
    const open = async (seed: string, blob: string) => {
      const delivery = await openFromMailbox(
        identityFromSeed('recipient', hexToBytes(seed)),
        (async function* () {
          yield hexToBytes(blob);
        })(),
      );
      const rows: unknown[] = [];
      for await (const message of delivery.messages)
        if (message.type === MESSAGE_TYPE.batch) rows.push(...message.body.rows);
      return { from: bytesToHex(delivery.senderIdentityKey), rows };
    };
    const toPoster = await open(built.posterSeed, built.toPoster.blob);
    expect(toPoster.from).toBe(built.bridge);
    expect(toPoster.rows.map((row) => JSON.stringify(row))).toEqual(built.rows.slice(0, 2));
    const toPayer = await open(built.payerSeed, built.toPayer.blob);
    expect(toPayer.from).toBe(built.poster);
    expect(toPayer.rows.map((row) => JSON.stringify(row))).toEqual([built.rows[1]]);

    const request = { requestId: built.requestId } as Parameters<typeof verifyPayStatus>[1];
    for (const row of built.rows) {
      const checked = verifyPayStatus(JSON.parse(row), request, built.bridge);
      expect('status' in checked).toBe(true);
    }
    // Another bridge's key, or another request, is refused.
    expect(verifyPayStatus(JSON.parse(built.rows[0]!), request, built.poster)).toEqual({
      refused: 'not_its_bridge',
    });
  });

  it('signs the collect and the purge as the service checks them', async () => {
    const built = await build();
    const check = (body: Record<string, unknown> | undefined, nonce: string) => {
      const message = utf8(
        `tapp-mailbox-challenge/v1\n${nonce}\n${built.poster}\n${built.collect.database}\ncollect`,
      );
      const signature = Uint8Array.from(atob(String(body?.signature)), (c) => c.charCodeAt(0));
      return ed25519.verify(signature, message, hexToBytes(built.poster));
    };
    expect(check(built.collect.token, 'nonce-1')).toBe(true);
    expect(check(built.collect.purge, 'nonce-3')).toBe(true);
  });
});
