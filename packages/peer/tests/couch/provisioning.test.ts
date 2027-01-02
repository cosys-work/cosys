import { describe, expect, it } from 'vitest';

import { bytesToHex } from '../../src/deps.ts';
import { identityFromSeed } from '../../src/identity.ts';
import { mailboxDatabaseName } from '../../src/couch/mailbox.ts';
import { pairScope } from '../../src/couch/pair.ts';
import { createProvisioningClient, ProvisioningError } from '../../src/couch/provisioning.ts';

/**
 * The client half of ADR-15 §2's provisioning service, against the server's own verifier.
 *
 * **The assertion that matters is not "it sends a signature" but "the signature the server
 * would accept".** The server is `@cosys/mailbox`, which never reaches a phone, so the two
 * halves of this protocol have no type in common and nothing but a string format keeping them
 * in step — exactly the shape that drifts. These tests run the signature this client produces
 * through `verifyChallenge`, which is the function the deployed service calls.
 */
const patient = identityFromSeed('device-patient', new Uint8Array(32).fill(1));
const daughter = identityFromSeed('device-daughter', new Uint8Array(32).fill(2));

interface Call {
  readonly path: string;
  readonly body: Record<string, unknown>;
}

/** The three routes, as `provision.mjs` shapes them, with nothing else in the way. */
function fakeService(overrides: Record<string, { status: number; body: unknown }> = {}) {
  const calls: Call[] = [];
  const issued = new Map<string, { identity: string; database: string; role: string }>();
  let nonces = 0;

  const fetch = (async (url: string | URL, init?: RequestInit) => {
    const path = String(url).replace('http://127.0.0.1:5999', '');
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    calls.push({ path, body });

    const override = overrides[path];
    if (override) {
      return new Response(JSON.stringify(override.body), { status: override.status });
    }
    if (path === '/challenge') {
      nonces += 1;
      const nonce = `nonce-${nonces}`;
      issued.set(nonce, {
        identity: String(body.identity),
        database: String(body.database),
        role: String(body.role),
      });
      return new Response(JSON.stringify({ nonce }), { status: 200 });
    }
    if (path === '/token' || path === '/purge') {
      const challenge = issued.get(String(body.nonce));
      if (!challenge) return new Response(JSON.stringify({ error: 'no such nonce' }), { status: 401 });
      const { verifyChallenge } = await import('../../../mailbox/src/tokens.ts');
      // The deployed service's own verifier, over the client's own signature.
      const ok = verifyChallenge({
        nonce: String(body.nonce),
        identityHex: String(body.identity),
        database: challenge.database,
        role: challenge.role,
        signatureBase64: String(body.signature),
      });
      if (!ok) return new Response(JSON.stringify({ error: 'bad signature' }), { status: 401 });
      return new Response(
        JSON.stringify(path === '/token' ? { token: `jwt-${nonces}`, database: challenge.database } : { purged: 1 }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ error: 'no such route' }), { status: 404 });
  }) as unknown as typeof globalThis.fetch;

  return { fetch, calls, issued };
}

/** The patient's mailbox at the daughter's, and the daughter's at the patient's. */
const writing = pairScope(patient, { recipient: daughter.publicKey, depositor: patient.publicKey });
const collecting = pairScope(patient, { recipient: patient.publicKey, depositor: daughter.publicKey });

const client = (service: ReturnType<typeof fakeService>, now?: () => number) =>
  createProvisioningClient({ server: 'http://127.0.0.1:5999', fetch: service.fetch, now });

describe('minting a token', () => {
  it('signs a challenge the deployed service accepts', async () => {
    const service = fakeService();
    const token = await client(service).token(patient, {
      role: 'deposit',
      recipient: daughter.publicKey,
      scope: writing,
    });
    expect(token).toBe('jwt-1');
  });

  it('asks about the database it is going to use, not a different one', async () => {
    const service = fakeService();
    const scope = writing;
    await client(service).token(patient, { role: 'deposit', recipient: daughter.publicKey, scope });

    // The signature covers the database name, so a challenge raised for one mailbox and spent
    // on another is refused by the server. Getting this wrong would look like a 401 nobody
    // could explain.
    const challenge = service.calls.find((call) => call.path === '/challenge');
    expect(challenge?.body.database).toBe(mailboxDatabaseName(daughter.publicKey, scope));
    expect(challenge?.body.identity).toBe(bytesToHex(patient.publicKey));
  });

  it('collects from its own mailbox, which is the recipient it names', async () => {
    const service = fakeService();
    await client(service).token(patient, {
      role: 'collect',
      recipient: patient.publicKey,
      scope: collecting,
    });
    const token = service.calls.find((call) => call.path === '/token');
    expect(token?.body.recipient).toBe(bytesToHex(patient.publicKey));
    expect(token?.body.role).toBe('collect');
  });

  it('names a group mailbox the way the server parses it', async () => {
    const service = fakeService();
    await client(service).token(patient, {
      role: 'deposit',
      recipient: daughter.publicKey,
      scope: { kind: 'group', groupId: 'abc123' },
    });
    // `g` and lowercase hex: ADR-16 §2's group, which the patient consented to in their own
    // signed record.
    expect(service.calls.find((call) => call.path === '/token')?.body.scope).toBe('gabc123');
  });

  it('carries the service’s own refusal rather than inventing one', async () => {
    const service = fakeService({ '/challenge': { status: 429, body: { error: 'this mailbox has had enough from you today' } } });
    await expect(
      client(service).token(patient, {
        role: 'deposit',
        recipient: daughter.publicKey,
        scope: writing,
      }),
    ).rejects.toThrow(/had enough from you today/);
  });

  it('says so when the service answers with something that is not a token', async () => {
    const service = fakeService({ '/token': { status: 200, body: { database: 'mbx-…' } } });
    await expect(
      client(service).token(patient, {
        role: 'deposit',
        recipient: daughter.publicKey,
        scope: writing,
      }),
    ).rejects.toThrow(ProvisioningError);
  });
});

describe('the token source', () => {
  it('mints once and reuses it, rather than once per request', async () => {
    const service = fakeService();
    let clock = 1_000;
    const source = client(service, () => clock).tokenSource(patient, {
      role: 'collect',
      recipient: patient.publicKey,
      scope: collecting,
    });

    expect(await source()).toBe('jwt-1');
    expect(await source()).toBe('jwt-1');
    // `CouchClient` asks on every request. A round trip each time would triple the requests a
    // sync makes, on the connection the mailbox exists because it is slow.
    expect(service.calls.filter((call) => call.path === '/token')).toHaveLength(1);
  });

  it('mints again before the old one expires', async () => {
    const service = fakeService();
    let clock = 1_000;
    const source = client(service, () => clock).tokenSource(patient, {
      role: 'collect',
      recipient: patient.publicKey,
      scope: collecting,
    });

    expect(await source()).toBe('jwt-1');
    // Five minutes less the headroom. A token that expires mid-request is a request that fails
    // for a reason the patient cannot act on.
    clock += 270_001;
    expect(await source()).toBe('jwt-2');
  });
});

describe('purging collected mail', () => {
  it('proves who it is with a collect signature over its own mailbox', async () => {
    const service = fakeService();
    const scope = collecting;
    await client(service).purge(patient, [{ id: 'frame-1', rev: '1-a' }], scope);

    const challenge = service.calls.find((call) => call.path === '/challenge');
    // The caller's own mailbox, named by the caller's own key — there is no form of this
    // request that touches anybody else's mail.
    expect(challenge?.body.database).toBe(mailboxDatabaseName(patient.publicKey, scope));
    expect(challenge?.body.role).toBe('collect');
    expect(service.calls.find((call) => call.path === '/purge')?.body.receipts).toEqual([
      { id: 'frame-1', rev: '1-a' },
    ]);
  });

  it('asks for nothing when there is nothing to purge', async () => {
    const service = fakeService();
    await client(service).purge(patient, [], collecting);
    expect(service.calls).toEqual([]);
  });
});
