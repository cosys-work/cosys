import { generateKeyPairSync } from 'node:crypto';

import { beforeEach, describe, expect, it } from 'vitest';

import { createProvisioningClient } from '../../peer/src/couch/provisioning.ts';
import { bytesToHex } from '../../peer/src/deps.ts';
import { signDirectoryRecord } from '../../peer/src/directory.ts';
import { identityFromSeed, type DeviceIdentity } from '../../peer/src/identity.ts';
import { mailboxStampTime } from '../../peer/src/mailbox-stamp.ts';
import { createMailboxService, pairingCodeDigest } from '../src/service.ts';
import { fakeCouchDb } from './fake-couchdb.mjs';

/**
 * A frame left with a pairing code never asks `POST /stamp`: the service writes it itself, so the
 * service stamps it as it writes it, when it holds a stamping key.
 */

const COUCH = 'http://127.0.0.1:5984';
const jwtKey = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  .privateKey.export({ format: 'pem', type: 'pkcs8' })
  .toString();
const bridge = identityFromSeed('lab-bridge', new Uint8Array(32).fill(31));
const patient = identityFromSeed('patient-phone', new Uint8Array(32).fill(33));
const hex = (identity: DeviceIdentity) => bytesToHex(identity.publicKey);
const CODE = '0123456789abcdef0123456789abcdef';
const INTAKE = { kind: 'group' as const, groupId: '1' };
const SEALED = new Uint8Array([1, 2, 3]);

let clock: number;
let couchdb: ReturnType<typeof fakeCouchDb>;

/** The service over the fake CouchDB, as a fetch a client can call. */
async function serve(stampingSeed?: Uint8Array) {
  const service = createMailboxService({
    couchUrl: COUCH,
    couchAuth: couchdb.adminAuth,
    signingKeyPem: jwtKey,
    fetch: couchdb.fetch as typeof fetch,
    now: () => clock,
    ...(stampingSeed === undefined ? {} : { stampingSeed }),
  });
  await service.ensureDirectory();
  return (async (url: string | URL, init: RequestInit = {}) => {
    const result = await service.handle(
      { method: init.method ?? 'GET', url: new URL(String(url)).pathname, headers: {} } as never,
      init.body ? JSON.parse(String(init.body)) : null,
    );
    return new Response(JSON.stringify(result.body), { status: result.status });
  }) as typeof fetch;
}

/** The bridge offers one code for a day, in its signed record. */
async function offer(handle: typeof fetch) {
  const signed = signDirectoryRecord(bridge, {
    mailboxKey: 'AA==',
    mailboxCertificate: 'AA==',
    endpoint: null,
    deposits: [],
    groups: { '1': [] },
    intake: { group: '1', offers: [{ digest: pairingCodeDigest(hex(bridge), CODE), until: new Date(clock + 86_400_000).toISOString() }] },
    updatedAt: new Date(clock).toISOString(),
  });
  const answer = await handle(`http://127.0.0.1:8787/directory/${hex(bridge)}`, { method: 'PUT', body: JSON.stringify(signed) });
  expect(answer.ok).toBe(true);
}

const held = () =>
  [...(couchdb.dbs.get(`mbx-${hex(bridge)}-g1`)?.docs.values() ?? [])].filter(
    (doc) => !String(doc._id).startsWith('_design/'),
  );

beforeEach(() => {
  couchdb = fakeCouchDb();
  // The real time: the CouchDB here refuses a token that has run out by the computer's own clock.
  clock = Date.now();
});

describe("a frame left with a code carries the service's receipt stamp", () => {
  it('is stamped as the service writes it, and the stamp dates that frame and no other', async () => {
    const handle = await serve(new Uint8Array(32).fill(77));
    const key = ((await (await handle('http://127.0.0.1:8787/stamp')).json()) as { key: string }).key;
    await offer(handle);
    const client = createProvisioningClient({ server: 'http://127.0.0.1:8787', now: () => clock, fetch: handle });
    await client.depositWithCode(patient, { recipient: bridge.publicKey, scope: INTAKE, code: CODE }, SEALED);
    const [doc] = held();
    expect(mailboxStampTime(doc?.stamp, SEALED, [key])).toBe(clock);
    expect(mailboxStampTime(doc?.stamp, new Uint8Array([9]), [key])).toBeNull();
  });

  it('carries no stamp when the service has no stamping key', async () => {
    const handle = await serve();
    await offer(handle);
    const client = createProvisioningClient({ server: 'http://127.0.0.1:8787', now: () => clock, fetch: handle });
    await client.depositWithCode(patient, { recipient: bridge.publicKey, scope: INTAKE, code: CODE }, SEALED);
    expect(held()).toHaveLength(1);
    expect(held()[0]).not.toHaveProperty('stamp');
  });
});
