import { describe, expect, it } from 'vitest';

import { bytesToHex, ed25519 } from '../src/deps.ts';
import { relayLine } from '../src/iroh.ts';
import {
  offeredRelays,
  offeredRelayUrl,
  RELAY_OFFER_MAX_MS,
  relayOfferProblem,
  signRelayOffer,
  type SignedRelayOffer,
} from '../src/relay-offer.ts';
import { dialRelays, listening } from '../src/relay-order.ts';

/** A device relaying for its paired people (ADR-15 §9, 2026-12-28; PLAN M58-16 (b)). */
const NOW = Date.parse('2026-12-28T10:00:00Z');
const at = (ms: number) => new Date(NOW + ms).toISOString();
const HOUR = 3_600_000;
const secret = new Uint8Array(32).fill(7);
const identityKey = bytesToHex(ed25519.getPublicKey(secret));
const endpointId = 'cd'.repeat(32);
const from = { identityKey, endpointId };
const PIN = 'A'.repeat(43) + '=';
const fields = {
  endpointId,
  url: 'https://127.0.0.1:7843',
  certPin: PIN,
  issuedAt: at(0),
  expiresAt: at(HOUR),
};
const signed = signRelayOffer(fields, secret);
const problem = (offer: unknown, now = NOW) => relayOfferProblem(offer, from, now);

describe('an offer to relay', () => {
  it('holds from its device until its end', () => {
    expect(problem(signed)).toBeNull();
    expect(problem(signed, NOW + HOUR - 1)).toBeNull();
    expect(problem(signed, NOW + HOUR)).toBe('expired');
    expect(problem(signed, NOW - HOUR)).toBe('not_yet');
  });

  it('names only the device that signed it', () => {
    const other = signRelayOffer(fields, new Uint8Array(32).fill(8));
    expect(problem(other)).toBe('another_device');
    expect(problem({ ...other, signer: identityKey })).toBe('signature');
    expect(problem(signRelayOffer({ ...fields, endpointId: 'ef'.repeat(32) }, secret))).toBe(
      'another_device',
    );
  });

  it('covers every field with its signature', () => {
    const changed: Partial<SignedRelayOffer>[] = [
      { url: 'https://127.0.0.1:7844' },
      { certPin: 'B'.repeat(43) + '=' },
      { issuedAt: at(-1000) },
      { expiresAt: at(2 * HOUR) },
    ];
    for (const change of changed) expect(problem({ ...signed, ...change })).toBe('signature');
  });

  it('is an address and a port, and never a name', () => {
    const url = (value: string) => problem(signRelayOffer({ ...fields, url: value }, secret));
    expect(url('https://127.0.0.1:1')).toBeNull();
    for (const bad of [
      'https://relay-1.localhost:7843',
      'https://[::1]:7843',
      'http://127.0.0.1:7843',
      'https://127.0.0.1',
      'https://127.0.0.1:0',
      'https://127.0.0.1:70000',
      'https://127.0.0.1:7843/path',
      'https://127.0.0.1:7843 x',
    ])
      expect(url(bad)).toBe('shape');
    for (const bad of [null, 'offer', {}, { ...signed, version: 2 }, { ...signed, certPin: 'x' }])
      expect(problem(bad)).toBe('shape');
  });

  it('runs twelve hours at most', () => {
    const long = { ...fields, expiresAt: at(RELAY_OFFER_MAX_MS + 1) };
    expect(problem(signRelayOffer(long, secret))).toBe('too_long');
  });
});

describe('using what is offered', () => {
  const offered = offeredRelays([signed], NOW);
  const OURS = 'https://relay-1.localhost';

  it('takes the latest from each device, three at most, and none that ended', () => {
    const offer = (device: number, issued: number) => ({
      ...signed,
      endpointId: `0${device}`.repeat(32),
      url: `https://127.0.0.1:${7000 + device * 10 + issued}`,
      issuedAt: at(issued),
      expiresAt: at(HOUR),
    });
    const all = [offer(1, 1), offer(1, 5), offer(2, 2), offer(3, 3), offer(4, 4)];
    expect(offeredRelays(all, NOW)).toEqual(
      [offer(1, 5), offer(4, 4), offer(3, 3)].map(offeredRelayUrl),
    );
    expect(offeredRelays(all, NOW + HOUR)).toEqual([]);
  });

  it('listens there only after every relay of ours, and dials through it last', () => {
    const plan = listening({ ours: OURS, verified: [], country: null, offered });
    expect(plan).toMatchObject({ home: OURS, alsoHome: offered, offered });
    const others = [{ url: 'https://relay-2.localhost' }];
    const two = listening({ ours: OURS, others, endpointId, verified: [], country: null, offered });
    expect(two.alsoHome?.at(-1)).toBe(offered[0]);
    expect(two.alsoHome).toHaveLength(2);
    const dial = dialRelays({ ours: OURS, hers: undefined, verified: [], modes: {}, offered });
    expect(dial).toEqual([OURS, ...offered]);
  });

  it("never shows it a token of ours, a signed pass or a clinic desk's", () => {
    const plan = listening({ ours: OURS, verified: [], country: null, offered });
    for (const token of ['v1.token', 'p2.token', 'd1.token']) {
      const { line } = relayLine(OURS, plan, token);
      expect(line).toContain(offered[0]);
      expect(line.split(token)).toHaveLength(2);
    }
  });

  it('changes nothing while nothing is offered', () => {
    const plain = listening({ ours: OURS, verified: [], country: null });
    expect(listening({ ours: OURS, verified: [], country: null, offered: [] })).toEqual(plain);
  });
});
