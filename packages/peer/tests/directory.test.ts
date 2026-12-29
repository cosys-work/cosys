import { describe, expect, it } from 'vitest';

import { createDirectoryClient, signDirectoryRecord } from '../src/directory.ts';
import { toBase64 } from '../src/deps.ts';
import { identityFromSeed } from '../src/identity.ts';
import { addressOf } from '../src/mailbox.ts';

/**
 * The directory client's deadline. Found in sitting 4 (2026-10-08): `publish` had none, so a PUT
 * whose connection died mid-request held the sync run for 52 minutes on the Galaxy M16, and every
 * later run queued behind it. Each call now gives up at the same deadline as `lookup`.
 */

/** A fetch that never answers, and rejects only when its signal is aborted, as a dead socket. */
function silentFetch(seen: { signal: AbortSignal | null }[]) {
  return ((_url: string | URL, init: RequestInit = {}) => {
    const signal = init.signal ?? null;
    seen.push({ signal });
    return new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
  }) as typeof globalThis.fetch;
}

const identity = identityFromSeed('device-1', new Uint8Array(32).fill(7));
const record = {
  mailboxKey: 'a2V5',
  mailboxCertificate: 'Y2VydA==',
  endpoint: null,
  deposits: [],
  updatedAt: new Date(0).toISOString(),
};

describe('the directory client gives up at its deadline', () => {
  it('when a publish never answers', async () => {
    const seen: { signal: AbortSignal | null }[] = [];
    const client = createDirectoryClient({
      server: 'http://127.0.0.1:8787',
      fetch: silentFetch(seen),
      timeoutMs: 20,
    });
    await expect(client.publish(identity, record)).rejects.toThrow();
    expect(seen[0]?.signal).not.toBeNull();
  });

  it('when a lookup never answers', async () => {
    const seen: { signal: AbortSignal | null }[] = [];
    const client = createDirectoryClient({
      server: 'http://127.0.0.1:8787',
      fetch: silentFetch(seen),
      timeoutMs: 20,
    });
    await expect(client.lookup(identity.publicKey)).rejects.toThrow();
    expect(seen[0]?.signal).not.toBeNull();
  });
});

describe('a record dated ahead', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const lookup = (aheadMs: number) => {
    const now = Date.parse('2026-12-28T00:00:00Z');
    const address = addressOf(identity);
    const signed = signDirectoryRecord(identity, {
      ...record,
      mailboxKey: toBase64(address.mailboxKey),
      mailboxCertificate: toBase64(address.certificate),
      updatedAt: new Date(now + aheadMs).toISOString(),
    });
    return createDirectoryClient({
      server: 'http://127.0.0.1:8787',
      now: () => now,
      fetch: async () => new Response(JSON.stringify(signed)),
    }).lookup(identity.publicKey);
  };

  it('is met while its clock is out by a week at most, either way, and refused past it', async () => {
    await expect(lookup(6 * DAY)).resolves.toMatchObject({ endpoint: null });
    await expect(lookup(-6 * DAY)).resolves.toMatchObject({ endpoint: null });
    await expect(lookup(8 * DAY)).rejects.toThrow('too far ahead');
    await expect(lookup(-8 * DAY)).rejects.toThrow('too old');
  });
});
