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
      scope: { kind: 'peer', peerKey: new Uint8Array(32).fill(2), pass: new Uint8Array(32).fill(3) },
      fromKey: new Uint8Array(32).fill(2),
      token: async () => 'token',
      fetch,
      // A memory of its own, so one test's refusal is not the next one's.
      stamp: createMailboxStamps({ server: 'https://mailbox.example', fetch, refusals: new Map() }),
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

describe('a service that stamps nothing is left unasked for an hour', () => {
  /** A `/stamp` that answers each call with the next status, and counts the calls. */
  const answering = (...statuses: number[]) => {
    const asked: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
      asked.push(String(input));
      const status = statuses.shift() ?? 404;
      if (status === 0) throw new Error('the network is down');
      return status === 200
        ? new Response(JSON.stringify({ key: stamper.key, stamps: [stamper.stamp(frameDigest(frame), '2027-01-01T10:00:00.000Z')] }), { status })
        : new Response('{}', { status });
    }) as typeof globalThis.fetch;
    return { asked, fetch };
  };
  const HOUR = 60 * 60 * 1000;

  it('after a 404, answers none without asking until the hour is out, then asks once more', async () => {
    let clock = 0;
    const { asked, fetch } = answering(404, 200);
    const stamps = createMailboxStamps({ server: 'https://a.example/', fetch, now: () => clock, refusals: new Map() });
    expect(await stamps(frameDigest(frame))).toBeNull();
    clock = HOUR - 1;
    expect(await stamps(frameDigest(frame))).toBeNull();
    expect(asked).toHaveLength(1);
    clock = HOUR;
    expect((await stamps(frameDigest(frame)))?.digest).toBe(frameDigest(frame));
    expect(asked).toEqual(['https://a.example/stamp', 'https://a.example/stamp']);
  });

  it('asks again at once after a 500 or a failure', async () => {
    const { asked, fetch } = answering(500, 0, 200);
    const stamps = createMailboxStamps({ server: 'https://a.example', fetch, now: () => 0, refusals: new Map() });
    expect(await stamps(frameDigest(frame))).toBeNull();
    expect(await stamps(frameDigest(frame))).toBeNull();
    expect(await stamps(frameDigest(frame))).not.toBeNull();
    expect(asked).toHaveLength(3);
  });

  it('remembers each service apart, and across stampers made for the same one', async () => {
    const refusals = new Map<string, number>();
    const first = answering(404);
    await createMailboxStamps({ server: 'https://a.example', fetch: first.fetch, now: () => 0, refusals })(frameDigest(frame));
    const again = answering(200);
    expect(await createMailboxStamps({ server: 'https://a.example', fetch: again.fetch, now: () => 0, refusals })(frameDigest(frame))).toBeNull();
    expect(again.asked).toHaveLength(0);
    const other = answering(200);
    expect(await createMailboxStamps({ server: 'https://b.example', fetch: other.fetch, now: () => 0, refusals })(frameDigest(frame))).not.toBeNull();
    expect(other.asked).toHaveLength(1);
  });
});
