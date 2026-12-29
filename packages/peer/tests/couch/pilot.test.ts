import { describe, expect, it } from 'vitest';

import { asKey, bytesToHex, fromUtf8, utf8 } from '../../src/deps.ts';
import { identityFromSeed } from '../../src/identity.ts';
import { addressOf } from '../../src/mailbox.ts';
import { createPilotClient, openPilotFrame, sealPilotFrame } from '../../src/couch/pilot.ts';
import { pilotMailboxName } from '../../src/couch/provisioning.ts';

/**
 * The pilot mailbox from the device's side (ADR-12 §M1, §M2, §M5), against a recorded `fetch`.
 *
 * The integration test in `src/telemetry` runs the same client against a real CouchDB. This
 * one pins the shape of each request, which is what the server reads: the key sent as both
 * `recipient` and `pilot`, a document id chosen by the device, and a conflict read as success.
 */

// A telemetry key is an Ed25519 key of its own role (ADR-12 §M1, PLAN M30-4 (b)): the identity
// here only computes its public half, and the brand says what it is.
const telemetryKey = identityFromSeed('unused', new Uint8Array(32).fill(41));
const key = {
  publicKey: asKey('telemetry', telemetryKey.publicKey),
  secretKey: asKey('telemetry', telemetryKey.secretKey),
};
const pilotRecipient = identityFromSeed('cosys-pilot', new Uint8Array(32).fill(42));

interface Call {
  readonly url: string;
  readonly body: Record<string, unknown> | null;
}

function recordingFetch(bulk: (docs: Record<string, unknown>[]) => unknown[]) {
  const calls: Call[] = [];
  const doFetch = (async (input: string, init?: { body?: string }) => {
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ url: input, body });
    const reply = (value: unknown, status = 200) =>
      new Response(JSON.stringify(value), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    if (input.endsWith('/challenge')) return reply({ nonce: 'n'.repeat(32) });
    if (input.endsWith('/token')) return reply({ token: 'jwt', database: 'x' });
    if (input.endsWith('/pilot-consent')) return reply({ enrolled: true });
    if (input.endsWith('/pilot-revoke')) return reply({ enrolled: false });
    if (input.endsWith('/_bulk_docs'))
      return reply(bulk((body?.docs ?? []) as Record<string, unknown>[]), 201);
    return reply({ error: 'no such thing here' }, 404);
  }) as unknown as typeof globalThis.fetch;
  return { calls, doFetch };
}

describe('the pilot client', () => {
  it('signs consent over its own pilot mailbox, naming itself as the mailbox', async () => {
    const { calls, doFetch } = recordingFetch(() => []);
    const client = createPilotClient({
      service: 'http://127.0.0.1:1',
      mailbox: 'http://127.0.0.1:2',
      fetch: doFetch,
    });

    await client.consent(key);

    const hex = bytesToHex(key.publicKey);
    expect(calls.map((call) => call.url)).toEqual([
      'http://127.0.0.1:1/challenge',
      'http://127.0.0.1:1/pilot-consent',
    ]);
    expect(calls[0]!.body).toMatchObject({
      identity: hex,
      database: pilotMailboxName(key.publicKey),
      role: 'deposit',
    });
    expect(calls[1]!.body).toMatchObject({
      identity: hex,
      recipient: hex,
      pilot: hex,
      role: 'deposit',
    });
  });

  it('deposits under the id it was given, into the database named for its key', async () => {
    const { calls, doFetch } = recordingFetch((docs) =>
      docs.map((doc) => ({ id: doc._id, rev: '1-a' })),
    );
    const client = createPilotClient({
      service: 'http://127.0.0.1:1',
      mailbox: 'http://127.0.0.1:2/',
      fetch: doFetch,
    });

    expect(await client.deposit(key, 'batch-2026-09-22', Uint8Array.of(1, 2, 3))).toBe('stored');

    const write = calls.find((call) => call.url.endsWith('/_bulk_docs'))!;
    expect(write.url).toBe(`http://127.0.0.1:2/${pilotMailboxName(key.publicKey)}/_bulk_docs`);
    const [doc] = write.body!.docs as Record<string, unknown>[];
    expect(doc).toMatchObject({
      _id: 'batch-2026-09-22',
      from: bytesToHex(key.publicKey),
      frame: 'AQID',
    });
    const token = calls.find((call) => call.url.endsWith('/token'))!;
    expect(token.body).toMatchObject({ pilot: bytesToHex(key.publicKey), role: 'deposit' });
  });

  it('reads a conflict as a day the server already holds, which is what makes a retry safe', async () => {
    const { doFetch } = recordingFetch((docs) =>
      docs.map((doc) => ({ id: doc._id, error: 'conflict' })),
    );
    const client = createPilotClient({
      service: 'http://127.0.0.1:1',
      mailbox: 'http://127.0.0.1:2',
      fetch: doFetch,
    });

    expect(await client.deposit(key, 'batch-2026-09-22', Uint8Array.of(1))).toBe('already-held');
  });

  it('throws on any other refusal, so the day stays owed', async () => {
    const { doFetch } = recordingFetch((docs) =>
      docs.map((doc) => ({ id: doc._id, error: 'forbidden' })),
    );
    const client = createPilotClient({
      service: 'http://127.0.0.1:1',
      mailbox: 'http://127.0.0.1:2',
      fetch: doFetch,
    });

    await expect(client.deposit(key, 'batch-2026-09-22', Uint8Array.of(1))).rejects.toThrow(
      /refused/,
    );
  });

  it('will not put an arbitrary string in a document id', async () => {
    const { calls, doFetch } = recordingFetch(() => []);
    const client = createPilotClient({
      service: 'http://127.0.0.1:1',
      mailbox: 'http://127.0.0.1:2',
      fetch: doFetch,
    });

    await expect(client.deposit(key, '../_design/mailbox', Uint8Array.of(1))).rejects.toThrow(
      TypeError,
    );
    expect(calls).toHaveLength(0);
  });
});

describe('the pilot frame', () => {
  it('opens only for the recipient, byte-identical, and names the telemetry key as sender', async () => {
    const payload = utf8('{"day":"2026-09-22"}');
    const blob = await sealPilotFrame(
      key,
      addressOf(pilotRecipient),
      payload,
      'pilot-batch-2026-09-22',
    );

    const opened = await openPilotFrame(pilotRecipient, blob);
    expect(opened.payload).toEqual(payload);
    expect(fromUtf8(opened.payload)).toBe('{"day":"2026-09-22"}');
    expect(opened.sender).toEqual(key.publicKey);

    const stranger = identityFromSeed('stranger', new Uint8Array(32).fill(43));
    await expect(
      (async () => {
        await openPilotFrame(stranger, blob);
      })(),
    ).rejects.toThrow();
  });

  it('refuses a recipient whose mailbox key is not certified by its identity', async () => {
    const forged = { ...addressOf(pilotRecipient), identityKey: key.publicKey };
    await expect(sealPilotFrame(key, forged, Uint8Array.of(1), 's')).rejects.toThrow(/certified/);
  });
});
