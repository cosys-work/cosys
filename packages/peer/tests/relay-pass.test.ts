import { describe, expect, it } from 'vitest';

import { identityFromSeed } from '../src/identity.ts';
import { createIrohTransport, irohEndpointId, type IrohBinding, type IrohEndpoint } from '../src/iroh.ts';
import { parseRelayAccessKey, relayAccessToken, withRelayAccess } from '../src/relay-access.ts';
import {
  createRelayAccessClient,
  createRelayPassCache,
  createRelayTokenSource,
  DEFAULT_RELAY_ACCESS_MODE,
  parseRelayAccessMode,
  parseRelayPass,
  RelayAccessError,
  RelayPassTimeoutError,
  RelayPassUnavailableError,
  type HeldPass,
  type IntegrityProvider,
  type RelayAccessEvent,
  type RelayAccessMode,
  type RelayAccessRoutes,
  type RelayPassStore,
} from '../src/relay-pass.ts';

/**
 * Which token the phone presents, per the relay-access flag (ADR-15 §9 step 3, second amendment
 * of 2026-09-27). Play Integrity and the relay's access routes are fakes: no network, no Google.
 */

const ENDPOINT = 'ab'.repeat(32);
const KEY = parseRelayAccessKey(`r1=${'00'.repeat(32)}`)!;
const DERIVED = relayAccessToken(KEY, ENDPOINT);
const PASS = `p1.k1.1790086400.${'5a'.repeat(32)}`;
const NONCE = 'AAAAAGqvAAB3d3d3d3d3d3d3d3d3d3d3CFTK_8ItcEMwJqEpFJDyoMu-P2BKKQxdPAXFhbDbWQE';

type Stub<T> = T | null | 'never' | 'throws';

function source(
  mode: RelayAccessMode,
  overrides: {
    integrity?: Stub<IntegrityProvider>;
    challenge?: Stub<RelayAccessRoutes['challenge']>;
    pass?: Stub<RelayAccessRoutes['pass']>;
    relay?: null;
    releaseKey?: typeof KEY | null;
    now?: () => number;
    store?: RelayPassStore | null;
  } = {},
) {
  const events: RelayAccessEvent[] = [];
  const asked: { nonce: string[]; passes: unknown[] } = { nonce: [], passes: [] };
  const stub = <F extends (...args: never[]) => Promise<unknown>>(
    given: Stub<F> | undefined,
    fallback: F,
  ): F => {
    if (given === 'never') return (() => new Promise(() => {})) as unknown as F;
    if (given === 'throws')
      return (async () => {
        throw new RelayAccessError(403, 'refused');
      }) as unknown as F;
    return (given ?? fallback) as F;
  };
  const integrity: IntegrityProvider | null =
    overrides.integrity === null
      ? null
      : stub(overrides.integrity, async (nonce: string) => {
          asked.nonce.push(nonce);
          return `verdict-over-${nonce}`;
        });
  const relay: RelayAccessRoutes | null =
    overrides.relay === null
      ? null
      : {
          challenge: stub(overrides.challenge, async () => NONCE),
          pass: stub(overrides.pass, async (request) => {
            asked.passes.push(request);
            return { pass: PASS, lifetimeSeconds: 86_400 };
          }),
        };
  const tokenFor = createRelayTokenSource({
    mode,
    releaseKey: overrides.releaseKey === undefined ? KEY : overrides.releaseKey,
    integrity,
    relay,
    now: overrides.now ?? (() => 1_000_000),
    store: overrides.store ?? null,
    stepTimeoutMs: 20,
    onEvent: (event) => events.push(event),
  });
  return { tokenFor, events, kinds: () => events.map((e) => e.kind), asked };
}

describe('the flag', () => {
  it('defaults to the derived token, the current path', () => {
    expect(DEFAULT_RELAY_ACCESS_MODE).toBe('derived-token');
    for (const value of [undefined, null, '', 'integrity', 'PLAY-INTEGRITY', 3]) {
      expect(parseRelayAccessMode(value)).toBe('derived-token');
    }
    expect(parseRelayAccessMode('play-integrity')).toBe('play-integrity');
    expect(parseRelayAccessMode('both')).toBe('both');
  });
});

describe('derived-token', () => {
  it('presents the derived token and never asks Google or the relay', async () => {
    const { tokenFor, asked } = source('derived-token');
    expect(await tokenFor(ENDPOINT)).toBe(DERIVED);
    expect(asked).toEqual({ nonce: [], passes: [] });
  });

  it('presents nothing in a build with no release key', async () => {
    expect(await source('derived-token', { releaseKey: null }).tokenFor(ENDPOINT)).toBeNull();
  });
});

describe('play-integrity', () => {
  it('asks for the relay’s nonce, has Google sign over it, and presents the pass it buys', async () => {
    const { tokenFor, asked, kinds } = source('play-integrity');
    expect(await tokenFor(ENDPOINT)).toBe(PASS);
    expect(asked.nonce).toEqual([NONCE]);
    expect(asked.passes).toEqual([
      { endpointId: ENDPOINT, nonce: NONCE, integrityToken: `verdict-over-${NONCE}` },
    ]);
    expect(kinds()).toEqual(['pass-issued']);
  });

  it('reuses a pass until an hour before it ends, timed on the phone from the lifetime', async () => {
    let now = 1_000_000;
    const { tokenFor, asked, kinds } = source('play-integrity', { now: () => now });
    await tokenFor(ENDPOINT);
    now += 22 * 60 * 60 * 1000;
    expect(await tokenFor(ENDPOINT)).toBe(PASS);
    expect(asked.passes).toHaveLength(1);
    now += 2 * 60 * 60 * 1000;
    await tokenFor(ENDPOINT);
    expect(asked.passes).toHaveLength(2);
    expect(kinds()).toEqual(['pass-issued', 'pass-reused', 'pass-issued']);
  });

  it('fails the bind when any step fails, and does not use the derived key', async () => {
    for (const [step, stage] of [
      ['challenge', 'challenge'],
      ['integrity', 'integrity'],
      ['pass', 'relay'],
    ] as const) {
      const { tokenFor, events } = source('play-integrity', { [step]: 'throws' });
      await expect(tokenFor(ENDPOINT)).rejects.toBeInstanceOf(RelayPassUnavailableError);
      expect(events).toEqual([expect.objectContaining({ kind: 'pass-failed', stage })]);
    }
    const garbage = source('play-integrity', {
      pass: async () => ({ pass: 'v1.r1.nonsense', lifetimeSeconds: 60 }),
    });
    await expect(garbage.tokenFor(ENDPOINT)).rejects.toBeInstanceOf(RelayPassUnavailableError);
    const notANonce = source('play-integrity', { challenge: async () => 'x' });
    await expect(notANonce.tokenFor(ENDPOINT)).rejects.toBeInstanceOf(RelayPassUnavailableError);
  });

  it('fails the bind when a step stalls, and the next call is not wedged', async () => {
    for (const step of ['challenge', 'integrity', 'pass'] as const) {
      const { tokenFor, events } = source('play-integrity', { [step]: 'never' });
      await expect(tokenFor(ENDPOINT)).rejects.toBeInstanceOf(RelayPassUnavailableError);
      await expect(tokenFor(ENDPOINT)).rejects.toBeInstanceOf(RelayPassUnavailableError);
      const error = (events[0] as { error: unknown }).error;
      expect(error).toBeInstanceOf(RelayPassTimeoutError);
      expect((error as RelayPassTimeoutError).code).toBe('RELAY_PASS_TIMEOUT');
    }
  });

  it('falls back to the derived path when the build cannot do Play Integrity at all', async () => {
    for (const missing of [{ integrity: null }, { relay: null }] as const) {
      const { tokenFor, kinds } = source('play-integrity', missing);
      expect(await tokenFor(ENDPOINT)).toBe(DERIVED);
      expect(kinds()).toEqual(['config-fallback']);
    }
  });
});

describe('both', () => {
  it('prefers a pass', async () => {
    expect(await source('both').tokenFor(ENDPOINT)).toBe(PASS);
  });

  it('presents the derived token when a step fails or stalls', async () => {
    for (const how of ['throws', 'never'] as const) {
      for (const step of ['challenge', 'integrity', 'pass'] as const) {
        const { tokenFor, kinds } = source('both', { [step]: how });
        expect(await tokenFor(ENDPOINT)).toBe(DERIVED);
        expect(kinds()).toEqual(['pass-failed']);
      }
    }
  });

  it('treats a provider that throws synchronously as a failed step', async () => {
    const { tokenFor } = source('both', {
      integrity: () => {
        throw new Error('not linked after all');
      },
    });
    expect(await tokenFor(ENDPOINT)).toBe(DERIVED);
  });

  it('keeps passes per endpoint: a pass for one id is never presented for another', async () => {
    const cache = createRelayPassCache();
    const other = 'cd'.repeat(32);
    const passes = new Map([
      [ENDPOINT, PASS],
      [other, `p1.k1.1790086400.${'6b'.repeat(32)}`],
    ]);
    const tokenFor = createRelayTokenSource({
      mode: 'both',
      releaseKey: KEY,
      integrity: async () => 't',
      relay: {
        challenge: async () => NONCE,
        pass: async ({ endpointId }) => ({
          pass: passes.get(endpointId)!,
          lifetimeSeconds: 86_400,
        }),
      },
      cache,
    });
    expect(await tokenFor(ENDPOINT)).toBe(PASS);
    expect(await tokenFor(other)).toBe(passes.get(other));
    expect(cache.size).toBe(2);
  });
});

describe('a pass, as the phone reads it', () => {
  it('names its key and expiry and is never mistaken for a derived token', () => {
    expect(parseRelayPass(PASS)).toEqual({ kid: 'k1', expiresAt: 1_790_086_400 });
    // The signed pass a listed relay checks with public keys (PLAN M58-5, M58-6).
    expect(parseRelayPass(`p2.k2.1790086400.${'7c'.repeat(64)}`)).toEqual({
      kid: 'k2',
      expiresAt: 1_790_086_400,
    });
    for (const bad of [
      `p2.k2.1790086400.${'7c'.repeat(32)}`,
      `p1.k1.1790086400.${'7c'.repeat(64)}`,
      `p3.k1.1790086400.${'7c'.repeat(64)}`,
      DERIVED,
      '',
      null,
      `p1.K1.1.${'5a'.repeat(32)}`,
      `p1.k1.x.${'5a'.repeat(32)}`,
      `${PASS}0`,
    ]) {
      expect(parseRelayPass(bad)).toBeNull();
    }
  });
});

describe('the relay access client', () => {
  function relay(answers: Record<string, { status: number; body: unknown }>) {
    const calls: { url: string; body: unknown }[] = [];
    const fetch = (async (url: string | URL, init: RequestInit = {}) => {
      calls.push({ url: String(url), body: JSON.parse(String(init.body)) });
      const answer = answers[new URL(String(url)).pathname]!;
      return new Response(JSON.stringify(answer.body), { status: answer.status });
    }) as typeof globalThis.fetch;
    return { client: createRelayAccessClient({ server: 'https://127.0.0.1:8443/', fetch }), calls };
  }

  it('posts the endpoint for a nonce, then the nonce and the token for a pass', async () => {
    const { client, calls } = relay({
      '/access/challenge': { status: 200, body: { nonce: NONCE } },
      '/access/pass': { status: 200, body: { pass: PASS, lifetimeSeconds: 86_400 } },
    });
    expect(await client.challenge(ENDPOINT)).toBe(NONCE);
    expect(
      await client.pass({ endpointId: ENDPOINT, nonce: NONCE, integrityToken: 'jwe' }),
    ).toEqual({ pass: PASS, lifetimeSeconds: 86_400 });
    expect(calls).toEqual([
      { url: 'https://127.0.0.1:8443/access/challenge', body: { endpoint: ENDPOINT } },
      {
        url: 'https://127.0.0.1:8443/access/pass',
        body: { endpoint: ENDPOINT, nonce: NONCE, token: 'jwe' },
      },
    ]);
  });

  it('throws a refusal with its status, and an answer without a nonce or a pass', async () => {
    const refused = relay({ '/access/challenge': { status: 429, body: { error: 'later' } } });
    await expect(refused.client.challenge(ENDPOINT)).rejects.toMatchObject({ status: 429 });
    const empty = relay({
      '/access/challenge': { status: 200, body: {} },
      '/access/pass': { status: 200, body: { pass: 1 } },
    });
    await expect(empty.client.challenge(ENDPOINT)).rejects.toMatchObject({ status: 502 });
    await expect(
      empty.client.pass({ endpointId: ENDPOINT, nonce: NONCE, integrityToken: 'x' }),
    ).rejects.toMatchObject({ status: 502 });
    await expect(empty.client.challenge('AB')).rejects.toThrow();
  });
});

describe('binding with a token source', () => {
  it('hands the crate what the source chose for this endpoint’s own id, over the release key', async () => {
    const urls: string[] = [];
    const endpoint: IrohEndpoint = {
      endpointId: () => 'e'.repeat(64),
      connect: () => Promise.reject(new Error('not in this test')),
      accept: () => Promise.reject(new Error('closed')),
      close: async () => {},
    };
    const binding: IrohBinding = {
      PeerEndpoint: {
        async bind(_secret, relayUrl) {
          urls.push(relayUrl);
          return endpoint;
        },
      },
    };
    const identity = identityFromSeed('phone-a', new Uint8Array(32).fill(7));
    const asked: string[] = [];
    for (const answer of [PASS, null]) {
      const transport = await createIrohTransport({
        binding,
        identity,
        relayUrl: 'http://127.0.0.1:3340',
        relayAccess: KEY,
        relayToken: async (id) => {
          asked.push(id);
          return answer;
        },
        resolve: async () => null,
        identify: async () => null,
      });
      await transport.close();
    }
    expect(asked).toEqual([irohEndpointId(identity), irohEndpointId(identity)]);
    expect(urls).toEqual([withRelayAccess('http://127.0.0.1:3340', PASS), 'http://127.0.0.1:3340']);
  });
});

describe('the daily quota', () => {
  function memoryStore() {
    const rows = new Map<string, HeldPass>();
    const store: RelayPassStore = {
      load: async (id) => rows.get(id) ?? null,
      save: async (id, held) => {
        rows.set(id, held);
      },
    };
    return { store, rows };
  }

  it('keeps the pass across a restart, so the next launch asks Google nothing', async () => {
    const { store, rows } = memoryStore();
    const first = source('play-integrity', { store });
    expect(await first.tokenFor(ENDPOINT)).toBe(PASS);
    expect(rows.get(ENDPOINT)?.pass).toBe(PASS);
    const relaunched = source('play-integrity', { store });
    expect(await relaunched.tokenFor(ENDPOINT)).toBe(PASS);
    expect(relaunched.asked.nonce).toEqual([]);
    expect(relaunched.kinds()).toEqual(['pass-reused']);
  });

  it('does not ask Google again for 24 h after the relay refused a verdict', async () => {
    let now = 1_000_000;
    const { store } = memoryStore();
    const refused = source('both', { pass: 'throws', store, now: () => now });
    expect(await refused.tokenFor(ENDPOINT)).toBe(DERIVED);
    now += 23 * 60 * 60 * 1000;
    const later = source('both', { store, now: () => now });
    expect(await later.tokenFor(ENDPOINT)).toBe(DERIVED);
    expect(later.asked.nonce).toEqual([]);
    expect(later.kinds()).toEqual(['pass-backoff']);
    now += 2 * 60 * 60 * 1000;
    const after = source('both', { store, now: () => now });
    expect(await after.tokenFor(ENDPOINT)).toBe(PASS);
  });

  it('waits 6 h after Google Play failed, and not at all when no nonce came to ask it with', async () => {
    let now = 1_000_000;
    const integrity = memoryStore();
    await source('both', { integrity: 'throws', store: integrity.store, now: () => now }).tokenFor(
      ENDPOINT,
    );
    expect(integrity.rows.get(ENDPOINT)?.backoffUntil).toBe(now + 6 * 60 * 60 * 1000);
    const unreachable = memoryStore();
    await source('both', {
      challenge: 'throws',
      store: unreachable.store,
      now: () => now,
    }).tokenFor(ENDPOINT);
    expect(unreachable.rows.size).toBe(0);
    const inBackoff = source('play-integrity', { store: integrity.store, now: () => now });
    await expect(inBackoff.tokenFor(ENDPOINT)).rejects.toBeInstanceOf(RelayPassUnavailableError);
    expect(inBackoff.asked.nonce).toEqual([]);
  });

  it('carries on when the store fails, as though there were none', async () => {
    const broken: RelayPassStore = {
      load: async () => {
        throw new Error('disk');
      },
      save: async () => {
        throw new Error('disk');
      },
    };
    expect(await source('play-integrity', { store: broken }).tokenFor(ENDPOINT)).toBe(PASS);
  });

  it('asks Google once for concurrent binds of one endpoint', async () => {
    const { tokenFor, asked } = source('play-integrity');
    const both = await Promise.all([tokenFor(ENDPOINT), tokenFor(ENDPOINT), tokenFor(ENDPOINT)]);
    expect(both).toEqual([PASS, PASS, PASS]);
    expect(asked.nonce).toHaveLength(1);
  });

  it('says when a held pass is due for renewal, and nothing for an endpoint without one', async () => {
    const { tokenFor } = source('play-integrity');
    expect(tokenFor.renewAt(ENDPOINT)).toBeNull();
    await tokenFor(ENDPOINT);
    expect(tokenFor.renewAt(ENDPOINT)).toBe(1_000_000 + 86_400_000 - 60 * 60 * 1000);
  });
});

describe('a step that times out', () => {
  it('aborts its own request', async () => {
    let aborted = false;
    const tokenFor = createRelayTokenSource({
      mode: 'both',
      releaseKey: KEY,
      integrity: async () => 't',
      relay: {
        challenge: (_id, signal) =>
          new Promise((_, reject) => {
            signal?.addEventListener('abort', () => {
              aborted = true;
              reject(new Error('aborted'));
            });
          }),
        pass: async () => ({ pass: PASS, lifetimeSeconds: 1 }),
      },
      stepTimeoutMs: 20,
    });
    expect(await tokenFor(ENDPOINT)).toBe(DERIVED);
    expect(aborted).toBe(true);
  });

  it('aborts the access client’s fetch with it', async () => {
    let signal: AbortSignal | undefined;
    const client = createRelayAccessClient({
      server: 'https://127.0.0.1:8443',
      fetch: ((_url: string, init: RequestInit) => {
        signal = init.signal ?? undefined;
        return new Promise((_, reject) =>
          signal?.addEventListener('abort', () => reject(new Error('aborted'))),
        );
      }) as unknown as typeof globalThis.fetch,
    });
    const controller = new AbortController();
    const pending = client.challenge(ENDPOINT, controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(signal?.aborted).toBe(true);
  });
});

describe('a bind that cannot have the relay', () => {
  it('fails in play-integrity mode rather than binding relay-less', async () => {
    const binds: string[] = [];
    const binding: IrohBinding = {
      PeerEndpoint: {
        async bind(_secret, relayUrl) {
          binds.push(relayUrl);
          throw new Error('not reached');
        },
      },
    };
    const identity = identityFromSeed('phone-a', new Uint8Array(32).fill(7));
    const { tokenFor } = source('play-integrity', { pass: 'throws' });
    await expect(
      createIrohTransport({
        binding,
        identity,
        relayUrl: 'http://127.0.0.1:3340',
        relayToken: tokenFor,
        resolve: async () => null,
        identify: async () => null,
      }),
    ).rejects.toBeInstanceOf(RelayPassUnavailableError);
    expect(binds).toEqual([]);
  });
});

describe('a renewal that fails, while the held pass still works', () => {
  const HOUR = 60 * 60 * 1000;
  const failing = (
    step: 'challenge' | 'integrity' | 'pass',
    how: 'throws' | 'never' = 'throws',
  ) => {
    let now = 1_000_000;
    let broken = false;
    let asked = 0;
    const rows = new Map<string, HeldPass>();
    const act = async <T>(name: string, value: T): Promise<T> => {
      if (name === 'integrity') asked += 1;
      if (!broken || name !== step) return value;
      if (how === 'never') return new Promise(() => {});
      throw new RelayAccessError(503, 'busy');
    };
    const tokenFor = createRelayTokenSource({
      mode: 'play-integrity',
      releaseKey: null,
      integrity: () => act('integrity', 'verdict'),
      relay: {
        challenge: () => act('challenge', NONCE),
        pass: () => act('pass', { pass: PASS, lifetimeSeconds: 86_400 }),
      },
      store: {
        load: async (id) => rows.get(id) ?? null,
        save: async (id, held) => void rows.set(id, held),
      },
      now: () => now,
      stepTimeoutMs: 20,
    });
    return {
      tokenFor,
      rows,
      asked: () => asked,
      pass: (ms: number) => (now += ms),
      breaks: () => (broken = true),
    };
  };

  it('presents the held pass until it ends, whichever step fails, and says when to ask again', async () => {
    for (const step of ['challenge', 'integrity', 'pass'] as const) {
      for (const how of ['throws', 'never'] as const) {
        const phone = failing(step, how);
        await phone.tokenFor(ENDPOINT);
        phone.breaks();
        const at = phone.pass(23.5 * HOUR);
        expect(await phone.tokenFor(ENDPOINT)).toBe(PASS);
        expect(phone.rows.get(ENDPOINT)?.pass).toBe(PASS);
        // Later than now, or the endpoint would be bound again at once, and never past the end.
        expect(phone.tokenFor.renewAt(ENDPOINT)).toBeGreaterThan(at);
        expect(phone.tokenFor.renewAt(ENDPOINT)).toBeLessThanOrEqual(1_000_000 + 24 * HOUR);
        phone.pass(HOUR);
        await expect(phone.tokenFor(ENDPOINT)).rejects.toBeInstanceOf(RelayPassUnavailableError);
      }
    }
  });

  it('does not spend another Google request while the relay is down, for a quarter of an hour', async () => {
    const phone = failing('pass');
    phone.breaks();
    await expect(phone.tokenFor(ENDPOINT)).rejects.toBeInstanceOf(RelayPassUnavailableError);
    await expect(phone.tokenFor(ENDPOINT)).rejects.toBeInstanceOf(RelayPassUnavailableError);
    expect(phone.asked()).toBe(1);
    phone.pass(HOUR / 4 + 1);
    await expect(phone.tokenFor(ENDPOINT)).rejects.toBeInstanceOf(RelayPassUnavailableError);
    expect(phone.asked()).toBe(2);
  });
});

describe('a held pass', () => {
  const forRelay = (relayName: string, store: RelayPassStore, lifetimeSeconds = 86_400) => {
    let asked = 0;
    const tokenFor = createRelayTokenSource({
      mode: 'play-integrity',
      releaseKey: null,
      integrity: async () => 'verdict',
      relay: {
        challenge: async () => NONCE,
        pass: async () => {
          asked += 1;
          return { pass: PASS, lifetimeSeconds };
        },
      },
      relayName,
      store,
      now: () => 1_000_000,
    });
    return { tokenFor, asked: () => asked };
  };
  const memory = (): RelayPassStore => {
    const rows = new Map<string, HeldPass>();
    return {
      load: async (id) => rows.get(id) ?? null,
      save: async (id, held) => void rows.set(id, held),
    };
  };

  it('is shown to the relay that minted it and to no other', async () => {
    const store = memory();
    await forRelay('relay-one', store).tokenFor(ENDPOINT);
    const same = forRelay('relay-one', store);
    await same.tokenFor(ENDPOINT);
    expect(same.asked()).toBe(0);
    const other = forRelay('relay-two', store);
    await other.tokenFor(ENDPOINT);
    expect(other.asked()).toBe(1);
  });

  it('is bought again once the caller says the relay no longer takes it', async () => {
    const phone = forRelay('', memory());
    await phone.tokenFor(ENDPOINT);
    await phone.tokenFor.forget(ENDPOINT);
    expect(phone.tokenFor.renewAt(ENDPOINT)).toBeNull();
    await phone.tokenFor(ENDPOINT);
    expect(phone.asked()).toBe(2);
  });

  it('is reused for half its life when that life is shorter than the renew margin', async () => {
    const phone = forRelay('', memory(), 1_800);
    await phone.tokenFor(ENDPOINT);
    await phone.tokenFor(ENDPOINT);
    expect(phone.asked()).toBe(1);
    expect(phone.tokenFor.renewAt(ENDPOINT)).toBe(1_000_000 + 900_000);
  });
});
