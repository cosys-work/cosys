import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { payQuoteSchema, payRequestSchema, requestMessage } from '../src/deps.ts';
import {
  cosignAsBusiness,
  cosignProblems,
  payIdentitySecret,
  payKeyOf,
  requestFromQuote,
} from '../src/pay-business.ts';
import { relationshipSecret } from '../src/pay-pairing.ts';

/**
 * A business taking payment by request, one set of rules for a SOMA persona and a business's own
 * desk app (ADR-28 calls 6, 19, 21). The vector this writes is what SOMA's kernel (`pay.rs`) must
 * reproduce: the poster's request from the quote, byte for byte, and the business's co-signature.
 * Run with `WRITE_PAY_VECTORS=1` to regenerate it, which is a change to the protocol.
 */
const FILE = join(__dirname, '../src/pay-business-vectors-v1.json');
const posterSeed = new Uint8Array(32).fill(0x11);
const businessSeed = new Uint8Array(32).fill(0x22);
const RELATIONSHIP = '00112233445566778899aabbccddeeff';
const PAYER = 'c'.repeat(64);
const NOW = new Date('2026-11-06T06:00:00.000Z');

const businessSecret = payIdentitySecret(businessSeed);
const quote = payQuoteSchema.parse({
  payee: payKeyOf(businessSecret),
  account: { kind: 'vpa', value: 'example-shop' },
  rails: ['rail-wallet'],
  amount: { minor: 250000, currency: 'NPR' },
  reference: 'Q-2026-17',
});
const request = requestFromQuote({
  quote,
  actorSecret: payIdentitySecret(posterSeed),
  relationshipSecret: relationshipSecret(posterSeed, 'cosys-public/pay/v1', RELATIONSHIP),
  payerKey: PAYER,
  purpose: 'goods',
  requestId: '01K9PAYREQ00000000000000BZ',
  deviceId: 'soma-p0',
  createdAt: '2026-11-06T06:00:00.000Z',
  expiresAt: '2026-11-13T06:00:00.000Z',
});
const signed = cosignAsBusiness(request, {
  secret: businessSecret,
  name: 'Example Shop',
  quotes: [quote],
  now: NOW,
});

describe('a business co-signing a request from its quote', () => {
  it('co-signs her request, every signature of hers kept, and it verifies as a co-signed request', () => {
    if (!('request' in signed)) throw new Error(signed.refused.join());
    expect(signed.request.signatures).toMatchObject(request.signatures);
    expect(signed.request.signatures.cosigner).toMatchObject({
      role: 'business',
      name: 'Example Shop',
      key: quote.payee,
    });
    expect(payRequestSchema.safeParse(signed.request).success).toBe(true);
    expect(requestMessage(signed.request)).toEqual(requestMessage(request));
  });

  it('refuses another business’s request, its own, a changed one, a co-signed one, and one run out', () => {
    const payee = quote.payee;
    const quotes = [quote];
    expect(cosignProblems(request, { payee: 'd'.repeat(64), quotes, now: NOW })).toEqual([
      'not_ours',
    ]);
    expect(
      cosignProblems(
        { ...request, amount: { minor: 1, currency: 'NPR' } },
        { payee, quotes, now: NOW },
      ),
    ).toEqual(['unsigned', 'no_quote']);
    if ('request' in signed)
      expect(cosignProblems(signed.request, { payee, quotes, now: NOW })).toEqual(['cosigned']);
    expect(
      cosignProblems(request, { payee, quotes, now: new Date('2026-11-14T00:00:00Z') }),
    ).toEqual(['expired']);
    expect(cosignProblems(request, { payee, quotes: [], now: NOW })).toEqual(['no_quote']);
    expect(cosignProblems({ nonsense: true }, { payee, quotes, now: NOW })).toEqual(['unreadable']);
    expect(() =>
      requestFromQuote({
        quote,
        actorSecret: businessSecret,
        relationshipSecret: businessSecret,
        payerKey: PAYER,
        purpose: 'goods',
        requestId: '01K9PAYREQ00000000000000BZ',
        deviceId: 'soma-p1',
        createdAt: '2026-11-06T06:00:00.000Z',
        expiresAt: '2026-11-13T06:00:00.000Z',
      }),
    ).toThrow(/never asks itself/);
  });

  it('holds the vector SOMA’s kernel reproduces (pay-business-vectors-v1.json)', () => {
    if (!('request' in signed)) throw new Error('setup');
    const vector = {
      about:
        'A business’s quote, a SOMA poster’s request from it and the business’s co-signature (ADR-28 calls 19, 21). Written by TypeScript (@cosys/peer pay-business.ts); SOMA’s kernel (pay.rs) must produce the same request from the same seeds and the same co-signature, and land it.',
      posterSeed: Buffer.from(posterSeed).toString('hex'),
      businessSeed: Buffer.from(businessSeed).toString('hex'),
      relationship: RELATIONSHIP,
      payerKey: PAYER,
      now: NOW.toISOString(),
      quote,
      request,
      cosigned: signed.request,
    };
    if (process.env.WRITE_PAY_VECTORS === '1')
      writeFileSync(FILE, `${JSON.stringify(vector, null, 2)}\n`);
    expect(JSON.parse(readFileSync(FILE, 'utf8'))).toEqual(vector);
  });
});
