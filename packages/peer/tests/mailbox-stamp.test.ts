import { describe, expect, it } from 'vitest';

import { createStamper } from '../../mailbox/src/stamp.ts';
import { createCouchMailbox } from '../src/couch/mailbox.ts';
import { createMailboxStamps, frameDigest, mailboxStampTime } from '../src/mailbox-stamp.ts';

const stamper = createStamper(new Uint8Array(32).fill(5));
const frame = new Uint8Array([1, 2, 3, 4, 5]);

describe("the mailbox's receipt stamp, from a device's side", () => {
  it("reads the service's own stamp over the frame, under a key it trusts", () => {
    const stamp = stamper.stamp(frameDigest(frame), '2027-01-01T10:00:00.000Z');
    expect(mailboxStampTime(stamp, frame, [stamper.key])).toBe(Date.parse('2027-01-01T10:00:00.000Z'));
  });

  it('dates nothing under a key it does not trust, for another frame, or once changed', () => {
    const stamp = stamper.stamp(frameDigest(frame), '2027-01-01T10:00:00.000Z');
    expect(mailboxStampTime(stamp, frame, [])).toBeNull();
    expect(mailboxStampTime(stamp, new Uint8Array([9]), [stamper.key])).toBeNull();
    expect(mailboxStampTime({ ...stamp, at: '2026-01-01T00:00:00.000Z' }, frame, [stamper.key])).toBeNull();
    expect(mailboxStampTime(undefined, frame, [stamper.key])).toBeNull();
  });
});

describe('a deposit with a stamp', () => {
  /** A CouchDB and a mailbox service in one fetch: what was written, and the stamps asked for. */
  const server = (stampAnswer: (digest: string) => Response) => {
    const docs: Record<string, unknown>[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      if (url.endsWith('/stamp')) return stampAnswer((body.digests as string[])[0]!);
      if (url.includes('/_bulk_docs')) {
        docs.push(...(body.docs as Record<string, unknown>[]));
        return new Response(JSON.stringify([{ id: 'f1', rev: '1-a' }]), { status: 201 });
      }
      if (url.includes('/_changes')) {
        const results = docs.map((doc, index) => ({ id: `f${index + 1}`, seq: String(index + 1), changes: [{ rev: '1-a' }], doc: { _id: `f${index + 1}`, _rev: '1-a', ...doc } }));
        return new Response(JSON.stringify({ results, last_seq: String(docs.length) }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof globalThis.fetch;
    return { docs, fetch };
  };
  const mailboxOver = (fetch: typeof globalThis.fetch) =>
    createCouchMailbox({
      server: 'https://mailbox.example',
      recipientKey: new Uint8Array(32).fill(1),
      scope: { kind: 'peer', peerKey: new Uint8Array(32).fill(2) },
      fromKey: new Uint8Array(32).fill(2),
      token: async () => 'token',
      fetch,
      stamp: createMailboxStamps({ server: 'https://mailbox.example', fetch }),
    });

  it('keeps the stamp beside the frame, and the receiver reads it back', async () => {
    const { docs, fetch } = server((digest) => new Response(JSON.stringify({ key: stamper.key, stamps: [stamper.stamp(digest, '2027-01-01T10:00:00.000Z')] }), { status: 200 }));
    const mailbox = mailboxOver(fetch);
    await mailbox.deposit(frame);
    expect((docs[0]!.stamp as { digest: string }).digest).toBe(frameDigest(frame));
    const [item] = await mailbox.collect();
    expect(mailboxStampTime(item!.stamp, item!.blob, [stamper.key])).toBe(Date.parse('2027-01-01T10:00:00.000Z'));
  });

  it('deposits without a stamp when the service gives none', async () => {
    const { docs, fetch } = server(() => new Response('{"error":"this mailbox stamps nothing"}', { status: 404 }));
    await mailboxOver(fetch).deposit(frame);
    expect(docs).toHaveLength(1);
    expect('stamp' in docs[0]!).toBe(false);
  });
});
