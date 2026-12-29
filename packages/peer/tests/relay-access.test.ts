import { describe, expect, it } from 'vitest';

import { identityFromSeed } from '../src/identity.ts';
import { createIrohTransport, irohEndpointId, type IrohBinding, type IrohEndpoint } from '../src/iroh.ts';
import {
  parseRelayAccessKey,
  relayAccessToken,
  RELAY_TOKEN_PARAM,
  withRelayAccess,
} from '../src/relay-access.ts';

/**
 * The relay access token (ADR-15 §9 step 3, amended 2026-09-27).
 *
 * The vector is shared with `packages/peer-relay/src/access.rs` and with the crate's dev-relay
 * test: if the phone and the relay ever derive different tokens, both suites fail on the same
 * line of arithmetic instead of a handset failing to reach the relay with no reason given.
 */
const KEY_ENTRY = 'r1=000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
const ENDPOINT = 'ab'.repeat(32);
const TOKEN = 'v1.r1.dec06698cbbe702619d4b02917816e73024f29ba07a6dd4d966467e608b58ba2';
const RELAY = 'http://127.0.0.1:3340';

describe('the relay access token', () => {
  it('is the shared vector', () => {
    const key = parseRelayAccessKey(KEY_ENTRY);
    expect(key).not.toBeNull();
    expect(relayAccessToken(key!, ENDPOINT)).toBe(TOKEN);
  });

  it('differs for every endpoint, so one phone’s token admits nobody else', () => {
    const key = parseRelayAccessKey(KEY_ENTRY)!;
    expect(relayAccessToken(key, 'cd'.repeat(32))).not.toBe(TOKEN);
  });

  it('differs for every release key', () => {
    const other = parseRelayAccessKey(`r2=${'11'.repeat(32)}`)!;
    expect(relayAccessToken(other, ENDPOINT)).toMatch(/^v1\.r2\.[0-9a-f]{64}$/);
    expect(relayAccessToken(other, ENDPOINT)).not.toBe(TOKEN);
  });

  it('reads no key from anything that is not kid=<64 hex>, which a build without one carries', () => {
    for (const bad of [
      undefined,
      null,
      '',
      'r1',
      '=00',
      'R1=' + '00'.repeat(32),
      'r1=00',
      `r1=${'zz'.repeat(32)}`,
    ]) {
      expect(parseRelayAccessKey(bad)).toBeNull();
    }
    expect(parseRelayAccessKey(` r1 = ${'AB'.repeat(32)} `)?.kid).toBe('r1');
  });

  it('refuses to derive for an id that is not an endpoint id', () => {
    const key = parseRelayAccessKey(KEY_ENTRY)!;
    expect(() => relayAccessToken(key, 'AB'.repeat(32))).toThrow();
    expect(() => relayAccessToken(key, 'ab')).toThrow();
  });
});

describe('the relay URL that crosses the FFI', () => {
  it('carries the token as one query parameter the crate splits off', () => {
    expect(withRelayAccess(RELAY, TOKEN)).toBe(`${RELAY}?${RELAY_TOKEN_PARAM}=${TOKEN}`);
    expect(withRelayAccess(`${RELAY}/?a=1`, TOKEN)).toBe(
      `${RELAY}/?a=1&${RELAY_TOKEN_PARAM}=${TOKEN}`,
    );
    expect(withRelayAccess(`${RELAY}/?`, TOKEN)).toBe(`${RELAY}/?${RELAY_TOKEN_PARAM}=${TOKEN}`);
    expect(withRelayAccess(`${RELAY}/#x`, TOKEN)).toBe(`${RELAY}/?${RELAY_TOKEN_PARAM}=${TOKEN}`);

    // A site relay's pin rides after the token, where the crate reads it (PLAN M58-4).
    const pin = 'A'.repeat(43) + '=';
    expect(withRelayAccess(`https://127.0.0.1:7843#pin=${pin}`, TOKEN)).toBe(
      `https://127.0.0.1:7843?${RELAY_TOKEN_PARAM}=${TOKEN}#pin=${pin}`,
    );
  });

  it('is the relay URL unchanged when there is no token', () => {
    expect(withRelayAccess(RELAY, null)).toBe(RELAY);
    expect(withRelayAccess(RELAY, '')).toBe(RELAY);
  });
});

describe('binding with a release key', () => {
  function capturing(): { binding: IrohBinding; urls: string[] } {
    const urls: string[] = [];
    const endpoint: IrohEndpoint = {
      endpointId: () => 'e'.repeat(64),
      connect: () => Promise.reject(new Error('not in this test')),
      accept: () => Promise.reject(new Error('closed')),
      close: async () => {},
    };
    return {
      urls,
      binding: {
        PeerEndpoint: {
          async bind(_secret, relayUrl) {
            urls.push(relayUrl);
            return endpoint;
          },
        },
      },
    };
  }

  const identity = identityFromSeed('phone-a', new Uint8Array(32).fill(7));

  it('hands the crate the token for this endpoint’s own id', async () => {
    const { binding, urls } = capturing();
    const key = parseRelayAccessKey(KEY_ENTRY)!;
    const transport = await createIrohTransport({
      binding,
      identity,
      relayUrl: RELAY,
      relayAccess: key,
      resolve: async () => null,
      identify: async () => null,
    });
    expect(urls).toEqual([withRelayAccess(RELAY, relayAccessToken(key, irohEndpointId(identity)))]);
    await transport.close();
  });

  it('hands it the bare relay URL when the build has no key', async () => {
    const { binding, urls } = capturing();
    for (const relayAccess of [undefined, null]) {
      const transport = await createIrohTransport({
        binding,
        identity,
        relayUrl: RELAY,
        relayAccess,
        resolve: async () => null,
        identify: async () => null,
      });
      await transport.close();
    }
    expect(urls).toEqual([RELAY, RELAY]);
  });
});
