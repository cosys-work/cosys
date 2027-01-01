import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { createMailboxService } from '../src/service.ts';
import { createStamper, MAX_STAMPS_PER_REQUEST, verifyMailboxStamp } from '../src/stamp.ts';

const seed = new Uint8Array(32).fill(7);
const digest = createHash('sha256').update('a sealed frame').digest('hex');
const other = createHash('sha256').update('another frame').digest('hex');

const service = (stampingSeed?: Uint8Array) =>
  createMailboxService({
    couchUrl: 'http://127.0.0.1:1',
    couchAuth: 'admin:unused',
    signingKeyPem: '',
    now: () => Date.parse('2027-01-01T10:00:00Z'),
    fetch: () => Promise.reject(new Error('the stamp asks nothing of CouchDB')),
    ...(stampingSeed === undefined ? {} : { stampingSeed }),
  });

describe('a stamp', () => {
  it('verifies under its key and digest, and not once anything is changed', () => {
    const stamper = createStamper(seed);
    const stamp = stamper.stamp(digest, '2027-01-01T10:00:00.000Z');
    expect(verifyMailboxStamp(stamp, digest, stamper.key)).toBe(true);
    expect(verifyMailboxStamp(stamp, other, stamper.key)).toBe(false);
    expect(verifyMailboxStamp({ ...stamp, at: '2026-12-01T00:00:00.000Z' }, digest, stamper.key)).toBe(false);
    expect(verifyMailboxStamp(stamp, digest, createStamper(new Uint8Array(32).fill(8)).key)).toBe(false);
    expect(verifyMailboxStamp(null, digest, stamper.key)).toBe(false);
  });

  it('takes only a 32-byte seed', () => {
    expect(() => createStamper(new Uint8Array(31))).toThrow(RangeError);
  });
});

describe('POST /stamp and GET /stamp', () => {
  it('stamps each digest asked, with the service clock, under the key GET /stamp gives', async () => {
    const mailbox = service(seed);
    const key = await mailbox.handle({ method: 'GET', url: '/stamp', headers: {} }, null);
    expect(key.status).toBe(200);
    const answer = await mailbox.handle({ method: 'POST', url: '/stamp', headers: {} }, { digests: [digest, other] });
    expect(answer.status).toBe(200);
    const body = answer.body as { key: string; stamps: { digest: string; at: string }[] };
    expect(body.key).toBe((key.body as { key: string }).key);
    expect(body.stamps.map((stamp) => stamp.digest)).toEqual([digest, other]);
    expect(body.stamps.every((stamp) => stamp.at === '2027-01-01T10:00:00.000Z')).toBe(true);
    expect(body.stamps.every((stamp) => verifyMailboxStamp(stamp, stamp.digest, body.key))).toBe(true);
  });

  it('refuses a body that names no digest, too many, or one that is not a digest', async () => {
    const mailbox = service(seed);
    for (const body of [null, { digests: [] }, { digests: ['nope'] }, { digests: Array.from({ length: MAX_STAMPS_PER_REQUEST + 1 }, () => digest) }]) {
      expect((await mailbox.handle({ method: 'POST', url: '/stamp', headers: {} }, body)).status).toBe(400);
    }
  });

  it('stamps nothing without a stamping key', async () => {
    const mailbox = service();
    expect((await mailbox.handle({ method: 'GET', url: '/stamp', headers: {} }, null)).status).toBe(404);
    expect((await mailbox.handle({ method: 'POST', url: '/stamp', headers: {} }, { digests: [digest] })).status).toBe(404);
  });
});
