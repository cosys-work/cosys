import { readFileSync, writeFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { signAssertion, verifyAssertion } from '../src/assertions.ts';
import {
  bridgeEntryBytes,
  bridgeEntryProblem,
  bridgePairingAssertion,
  decodeBridgeInvite,
  encodeBridgeInvite,
  pairingCodeDigest,
  type BridgeDirectoryEntry,
} from '../src/bridge-directory.ts';
import { mailboxDatabaseName } from '../src/couch/mailbox.ts';
import { pairScope } from '../src/couch/pair.ts';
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
import { addressOf, openFromMailbox, type MailboxAddress } from '../src/mailbox.ts';
import { MESSAGE_TYPE, type Message } from '../src/messages.ts';
import { payRow } from '../src/pay-rows.ts';
import { encodeHandshake, frameHandshake, sealMessages } from '../src/wire.ts';

/**
 * **The route to a payment bridge, for SOMA's kernel** (ADR-28 §3.5, §11; PLAN M31-4 for SOMA).
 * A SOMA poster pairs with the payment bridge and deposits her co-signed request to it, and a SOMA
 * payer deposits his `pay:open`, each from the kernel in Rust (`pay_bridge.rs`): the mailbox seal,
 * the deposit token's signed challenge, the pairing assertion and the bridge's entry and directory
 * record, byte for byte as this package makes and reads them.
 *
 * `pay-bridge-route-vectors-v1.json` holds them. This file checks every value in it against this
 * package's own code (the seal by opening it, the challenge through the provisioning client, the
 * rows as `signAssertion` and `payRow` write them), and rewrites the file when
 * `WRITE_PAY_ROUTE_VECTORS=1`. The kernel's tests read the same file.
 */

const FILE = new URL('../src/pay-bridge-route-vectors-v1.json', import.meta.url);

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

async function build() {
  const poster = identityFromSeed('soma-poster', fill(0x31));
  const bridge = identityFromSeed('pay-bridge', fill(0x32));
  const operatorSeed = fill(0x35);
  const operator = bytesToHex(ed25519.getPublicKey(operatorSeed));
  const posterKey = bytesToHex(poster.publicKey);
  const bridgeKey = bytesToHex(bridge.publicKey);
  const address = addressOf(bridge);

  const entry: BridgeDirectoryEntry = {
    version: 1,
    bridgeKey,
    name: 'Payment bridge',
    operator: 'Example Operator',
    clinicKey: null,
    protocols: ['r2p'],
    kinds: ['pay:status'],
    tier: { name: 'standard' },
    backupWindowDays: 30,
    issuedAt: '2026-11-01T00:00:00.000Z',
    expiresAt: '2027-10-01T00:00:00.000Z',
  };
  const signed = {
    entry,
    signer: operator,
    signature: bytesToHex(ed25519.sign(bridgeEntryBytes(entry), operatorSeed)),
  };
  const code = '0123456789abcdef0123456789abcdef';
  const subject = 'r2p:soma';
  const invite = encodeBridgeInvite({ signed, subject, code });

  const pairing = signAssertion(
    {
      id: '01KR0000000000000000000001',
      deviceId: 'soma-p1',
      occurredAt: '2026-11-06T12:00:00.000Z',
      recordedAt: '2026-11-06T12:00:00.000Z',
    },
    bridgePairingAssertion({ bridgeKey, subject, code, validFrom: '2026-11-06T12:00:00.000Z' }),
    poster.secretKey,
  );
  // An open's payload as the kernel writes it: its keys in the order serde_json keeps them.
  const open = {
    at: '2026-11-06T12:00:00.000Z',
    deviceId: 'soma-p2',
    id: '01KR0000000000000000000002',
    rail: 'rail-wallet',
    requestId: '01KR0000000000000000000003',
    signature: 'c2lnbmF0dXJl',
  };
  const openRow = payRow(
    { kind: 'pay:open', open } as unknown as Parameters<typeof payRow>[0],
    '2026-11-06T12:00:01.000Z',
  );

  const session = `payreq-${posterKey.slice(0, 8)}-1793966400000`;
  const ephemeral = fill(0x33);
  const nonceBase = fill(0x34, 16);
  const rows = [pairing, openRow];
  const blob = await sealFixed(
    poster,
    address,
    [
      { type: MESSAGE_TYPE.batch, body: { deviceId: 'soma-p1', after: null, rows } },
      { type: MESSAGE_TYPE.done },
    ],
    session,
    ephemeral,
    nonceBase,
  );

  // The challenge, as the provisioning client signs it.
  const nonce = 'nonce-0123456789';
  const scope = pairScope(poster, { recipient: bridge.publicKey, depositor: poster.publicKey });
  const peerDatabase = mailboxDatabaseName(bridge.publicKey, scope);
  const asked: Record<string, unknown>[] = [];
  const client = createProvisioningClient({
    server: 'http://127.0.0.1:5999',
    fetch: (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      asked.push(body);
      return new Response(JSON.stringify(asked.length === 1 ? { nonce } : { token: 't' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch,
  });
  await client.token(poster, {
    role: 'deposit',
    recipient: bridge.publicKey,
    scope,
  });

  const record = signDirectoryRecord(bridge, {
    mailboxKey: toBase64(address.mailboxKey),
    mailboxCertificate: toBase64(address.certificate),
    endpoint: null,
    deposits: [bytesToHex(ed25519.getPublicKey(fill(0x36))), posterKey],
    groups: { '1': [] },
    intake: {
      group: '1',
      offers: [
        { digest: pairingCodeDigest(bridgeKey, code), until: '2026-12-01T00:00:00.000Z' },
        { digest: 'a'.repeat(64), until: '2026-12-02T00:00:00.000Z', reusable: true },
      ],
    },
    updatedAt: '2026-11-06T11:00:00.000Z',
  });

  return {
    note: 'Written by packages/peer/src/pay-bridge-route.test.ts (WRITE_PAY_ROUTE_VECTORS=1) from this package’s own code; SOMA’s kernel (pay_bridge.rs) must reproduce every byte. Fixed seeds: poster 0x31, bridge 0x32, operator 0x35; ephemeral X25519 secret 0x33, nonce base 0x34.',
    posterSeed: bytesToHex(fill(0x31)),
    bridgeSeed: bytesToHex(fill(0x32)),
    operatorSeed: bytesToHex(operatorSeed),
    poster: posterKey,
    bridge: bridgeKey,
    operator,
    address: {
      mailboxKey: bytesToHex(address.mailboxKey),
      certificate: bytesToHex(address.certificate),
    },
    seal: {
      session,
      deviceId: 'soma-p1',
      ephemeral: bytesToHex(ephemeral),
      nonceBase: bytesToHex(nonceBase),
      rows: rows.map((row) => JSON.stringify(row)),
      blob: bytesToHex(blob),
    },
    open,
    openRecordedAt: '2026-11-06T12:00:01.000Z',
    challenge: {
      nonce,
      database: peerDatabase,
      groupDatabase: mailboxDatabaseName(bridge.publicKey, { kind: 'group', groupId: '1' }),
      role: 'deposit',
      signature: String(asked[1]?.signature ?? ''),
      token: asked[1],
    },
    pairing: {
      code,
      subject,
      digest: pairingCodeDigest(bridgeKey, code),
      id: '01KR0000000000000000000001',
      deviceId: 'soma-p1',
      at: '2026-11-06T12:00:00.000Z',
      row: JSON.stringify(pairing),
    },
    entry: { signed, bytes: bytesToHex(bridgeEntryBytes(entry)), invite },
    record,
  };
}

describe('the route to a payment bridge, as SOMA’s kernel takes it', () => {
  it('matches the vectors this package’s code writes', async () => {
    const built = await build();
    if (process.env.WRITE_PAY_ROUTE_VECTORS === '1')
      writeFileSync(FILE, `${JSON.stringify(built, null, 2)}\n`);
    const held = JSON.parse(readFileSync(FILE, 'utf8')) as unknown;
    expect(held).toEqual(JSON.parse(JSON.stringify(built)));
  });

  it('opens the fixed seal as the bridge opens a deposit, with both rows inside', async () => {
    const built = await build();
    const bridge = identityFromSeed('pay-bridge', hexToBytes(built.bridgeSeed));
    const delivery = await openFromMailbox(
      bridge,
      (async function* () {
        yield hexToBytes(built.seal.blob);
      })(),
    );
    expect(bytesToHex(delivery.senderIdentityKey)).toBe(built.poster);
    const messages: Message[] = [];
    for await (const message of delivery.messages) messages.push(message);
    expect(messages.map((m) => m.type)).toEqual([MESSAGE_TYPE.batch, MESSAGE_TYPE.done]);
    const batch = messages[0] as Extract<Message, { type: typeof MESSAGE_TYPE.batch }>;
    expect(batch.body.rows.map((row) => JSON.stringify(row))).toEqual(built.seal.rows);
  });

  it('signs the challenge, the pairing and the entry as the receivers check them', async () => {
    const built = await build();
    const challenge = utf8(
      `tapp-mailbox-challenge/v1\n${built.challenge.nonce}\n${built.poster}\n${built.challenge.database}\n${built.challenge.role}`,
    );
    const signature = Uint8Array.from(atob(built.challenge.signature), (c) => c.charCodeAt(0));
    expect(ed25519.verify(signature, challenge, hexToBytes(built.poster))).toBe(true);

    const pairing = JSON.parse(built.pairing.row) as Parameters<typeof verifyAssertion>[0];
    const verified = verifyAssertion(pairing, {
      receiver: built.bridge,
      clinics: [],
      now: Date.parse('2026-11-06T12:00:00.000Z'),
    });
    expect('payload' in verified).toBe(true);

    expect(
      bridgeEntryProblem(built.entry.signed, [built.operator], Date.parse('2026-11-06T12:00:00Z')),
    ).toBeNull();
    expect(decodeBridgeInvite(built.entry.invite)?.code).toBe(built.pairing.code);
    expect(verifyDirectoryRecord(built.record)).toBe(true);
  });
});
