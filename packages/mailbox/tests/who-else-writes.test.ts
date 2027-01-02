import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { beforeEach, describe, expect, it } from 'vitest';

import { signRotation } from '../../peer/src/account/rotation.ts';
import { createCouchMailbox, mailboxDatabaseName } from '../../peer/src/couch/mailbox.ts';
import {
  depositorEntry as peerEntry,
  listsDepositor,
  mailboxPass,
  pairName as peerName,
  pairScope,
} from '../../peer/src/couch/pair.ts';
import { createProvisioningClient } from '../../peer/src/couch/provisioning.ts';
import { bytesToHex } from '../../peer/src/deps.ts';
import { signDirectoryRecord, type DirectoryRecord } from '../../peer/src/directory.ts';
import { identityFromSeed, type DeviceIdentity } from '../../peer/src/identity.ts';
import { createMailboxService, depositorEntry, pairName } from '../src/service.ts';
import { fakeCouchDb } from './fake-couchdb.mjs';

/**
 * One peer cannot tell that another exists (the patient app's ADR-16 §2): not from her record, not
 * from what a mailbox is called, and not from what the service answers. The client is the phone's.
 *
 * Over the CouchDB in memory, and over a real one when `MAILBOX_COUCH` names it, as
 * `http://user:password@host:port`, with `MAILBOX_COUCH_KEY` the file of the key it checks tokens by
 * (`[jwt_keys] ec:mailbox`).
 */
const REAL = process.env.MAILBOX_COUCH === undefined ? null : new URL(process.env.MAILBOX_COUCH);
const COUCH = REAL === null ? 'http://127.0.0.1:5984' : REAL.origin;
const jwtKey =
  REAL === null
    ? generateKeyPairSync('ec', { namedCurve: 'P-256' })
        .privateKey.export({ format: 'pem', type: 'pkcs8' })
        .toString()
    : readFileSync(String(process.env.MAILBOX_COUCH_KEY), 'utf8');

/** Each run has its own people, so that a real server holds nothing of theirs from before. */
const seed = () => crypto.getRandomValues(new Uint8Array(32));
const hex = (who: DeviceIdentity) => bytesToHex(who.publicKey);
const SERVICE = 'http://127.0.0.1:8787';

let mother: DeviceIdentity;
let son: DeviceIdentity;
let daughter: DeviceIdentity;
let motherSeed: Uint8Array;
let couch: typeof fetch;
let handle: typeof fetch;
let client: ReturnType<typeof createProvisioningClient>;

/** Her record, as her phone signs and sends it. */
async function publish(
  who: DeviceIdentity,
  deposits: readonly string[],
  more: Partial<DirectoryRecord> = {},
): Promise<Response> {
  const signed = signDirectoryRecord(who, {
    mailboxKey: 'AA==',
    mailboxCertificate: 'AA==',
    endpoint: null,
    deposits,
    updatedAt: new Date().toISOString(),
    ...more,
  });
  return handle(`${SERVICE}/directory/${hex(who)}`, { method: 'PUT', body: JSON.stringify(signed) });
}
const recordOf = async (who: DeviceIdentity) =>
  ((await (await handle(`${SERVICE}/directory/${hex(who)}`)).json()) as { record: DirectoryRecord })
    .record;
const into = (depositor: DeviceIdentity, own = depositor) =>
  pairScope(own, { recipient: mother.publicKey, depositor: depositor.publicKey });
const tokenFor = (depositor: DeviceIdentity) =>
  client.token(depositor, {
    role: 'deposit',
    recipient: mother.publicKey,
    scope: into(depositor),
  });

beforeEach(async () => {
  motherSeed = seed();
  mother = identityFromSeed('mother', motherSeed);
  son = identityFromSeed('son', seed());
  daughter = identityFromSeed('daughter', seed());
  const fake = fakeCouchDb();
  couch = REAL === null ? (fake.fetch as typeof fetch) : fetch;
  const service = createMailboxService({
    couchUrl: COUCH,
    couchAuth: REAL === null ? fake.adminAuth : `${REAL.username}:${REAL.password}`,
    signingKeyPem: jwtKey,
    fetch: couch,
  });
  await service.ensureDirectory();
  handle = (async (url: string | URL, init: RequestInit = {}) => {
    const result = await service.handle(
      { method: init.method ?? 'GET', url: new URL(String(url)).pathname, headers: {} } as never,
      init.body ? JSON.parse(String(init.body)) : null,
    );
    return new Response(JSON.stringify(result.body), { status: result.status });
  }) as typeof fetch;
  client = createProvisioningClient({ server: SERVICE, fetch: handle });
  expect((await publish(mother, [hex(son), hex(daughter)])).ok).toBe(true);
});

describe('who else writes to her', () => {
  it('is not in her record, where each of them finds only themselves', async () => {
    const record = await recordOf(mother);
    expect(record.deposits).toHaveLength(2);
    expect(JSON.stringify(record)).not.toContain(hex(son));
    expect(JSON.stringify(record)).not.toContain(hex(daughter));
    expect(listsDepositor(son, record)).toBe(true);
    expect(listsDepositor(daughter, record)).toBe(true);
    expect(listsDepositor(identityFromSeed('stranger', seed()), record)).toBe(false);
    // The son knows his sister's key. All he can make with it is a pass of his own.
    const guess = mailboxPass(son, { recipient: mother.publicKey, depositor: son.publicKey });
    expect(record.deposits).not.toContain(peerEntry(daughter.publicKey, guess));
    expect(() =>
      mailboxPass(son, { recipient: mother.publicKey, depositor: daughter.publicKey }),
    ).toThrow(/one of the two/);
  });

  it('does not show in what CouchDB says of the names he can make', async () => {
    await tokenFor(daughter);
    const his = await tokenFor(son);
    const names = [`mbx-${hex(mother)}-${hex(daughter)}`, ...(await recordOf(mother)).deposits.map((entry) => `mbx-${hex(mother)}-${entry}`)];
    for (const name of names) {
      for (const headers of [{}, { authorization: `Bearer ${his}` }]) {
        expect((await couch(`${COUCH}/${name}`, { headers })).status).toBe(404);
      }
    }
    // Her mailbox with the daughter does exist, by the name the two of them make.
    const hers = mailboxDatabaseName(mother.publicKey, into(daughter));
    const refused = await couch(`${COUCH}/${hers}`, { headers: { authorization: `Bearer ${his}` } });
    expect([401, 403]).toContain(refused.status);
  });

  it('still lets a frame through: the depositor writes it and she collects it', async () => {
    const at = { server: COUCH, recipientKey: mother.publicKey, fetch: couch };
    const write = createCouchMailbox({
      ...at,
      scope: into(daughter),
      fromKey: daughter.publicKey,
      token: () => tokenFor(daughter),
    });
    await write.deposit(new Uint8Array([1, 2, 3]));
    const scope = into(daughter, mother);
    const read = createCouchMailbox({
      ...at,
      scope,
      token: client.tokenSource(mother, { role: 'collect', recipient: mother.publicKey, scope }),
      purge: (receipts) => client.purge(mother, receipts, scope),
    });
    const got = await read.collect();
    expect(got.map((item) => [...item.blob])).toEqual([[1, 2, 3]]);
    await read.purgeCollected(got.map((item) => item.receipt));
    expect(await read.collect()).toEqual([]);
  });
});

describe('a key that signs and shares no secret', () => {
  // The neutral point: a signature under it verifies, and no secret can be agreed with it.
  const bad = new Uint8Array(32);
  bad[0] = 1;

  it('stops nobody: her record leaves it out, and its mailbox is empty', async () => {
    const pair = { recipient: mother.publicKey, depositor: bad };
    expect(() => mailboxPass(mother, pair)).toThrow();
    const later = { updatedAt: new Date(Date.now() + 1_000).toISOString() };
    expect((await publish(mother, [bytesToHex(bad), hex(son)], later)).ok).toBe(true);
    expect((await recordOf(mother)).deposits).toHaveLength(1);

    const scope = pairScope(mother, pair);
    const read = createCouchMailbox({
      server: COUCH,
      recipientKey: mother.publicKey,
      fetch: couch,
      scope,
      token: client.tokenSource(mother, { role: 'collect', recipient: mother.publicKey, scope }),
    });
    expect(await read.collect()).toEqual([]);
    await tokenFor(son);
  });

  it('is still asked for only by one of the two', () => {
    expect(() => pairScope(son, { recipient: mother.publicKey, depositor: bad })).toThrow(
      /one of the two/,
    );
  });
});

describe('who may write to her', () => {
  const ask = async (who: DeviceIdentity, more: Record<string, unknown>, database: string) => {
    const { nonce, signature } = await signed(who, database);
    return handle(`${SERVICE}/token`, {
      method: 'POST',
      body: JSON.stringify({
        identity: hex(who),
        nonce,
        signature,
        role: 'deposit',
        recipient: hex(mother),
        ...more,
      }),
    });
  };
  /** A challenge signed by `who`, taken from the client's own request. */
  async function signed(who: DeviceIdentity, database: string) {
    const { ed25519, toBase64, utf8 } = await import('../../peer/src/deps.ts');
    const { nonce } = (await (
      await handle(`${SERVICE}/challenge`, {
        method: 'POST',
        body: JSON.stringify({ identity: hex(who), database, role: 'deposit' }),
      })
    ).json()) as { nonce: string };
    const bytes = utf8(`tapp-mailbox-challenge/v1\n${nonce}\n${hex(who)}\n${database}\ndeposit`);
    return { nonce, signature: toBase64(ed25519.sign(bytes, who.secretKey)) };
  }

  it('is nobody her record does not list, and nobody without the pass', async () => {
    const stranger = identityFromSeed('stranger', seed());
    await expect(tokenFor(stranger)).rejects.toThrow(/not allowed you/);
    const old = `mbx-${hex(mother)}-${hex(son)}`;
    expect((await ask(son, { scope: hex(son) }, old)).status).toBe(403);
    // His sister's pass, given to somebody else, opens nothing: the entry is for her key.
    const scope = into(daughter);
    const database = mailboxDatabaseName(mother.publicKey, scope);
    const lent = { scope: pairName(bytesToHex(scope.pass)), pass: bytesToHex(scope.pass) };
    expect((await ask(stranger, lent, database)).status).toBe(403);
    expect((await ask(daughter, lent, database)).status).toBe(200);
  });

  it('is nobody any more once she leaves them out', async () => {
    await tokenFor(daughter);
    await publish(mother, [hex(son)], { updatedAt: new Date(Date.now() + 1_000).toISOString() });
    await expect(tokenFor(daughter)).rejects.toThrow(/not allowed you/);
    await tokenFor(son);
  });

  it('is a member of a group she allowed, and her record does not say who the members are', async () => {
    await publish(mother, [hex(son), hex(daughter)], {
      groups: { ab: [hex(daughter)] },
      updatedAt: new Date(Date.now() + 1_000).toISOString(),
    });
    expect(JSON.stringify(await recordOf(mother))).not.toContain(hex(daughter));
    const group = { role: 'deposit' as const, recipient: mother.publicKey, scope: { kind: 'group' as const, groupId: 'ab' } };
    expect(await client.token(daughter, group)).toBeTypeOf('string');
    await expect(client.token(son, group)).rejects.toThrow(/not one you may write to/);
  });

  it('gives no mailbox to a collector whose record expects none from them', async () => {
    const stranger = identityFromSeed('stranger', seed());
    await expect(
      client.token(mother, {
        role: 'collect',
        recipient: mother.publicKey,
        scope: into(stranger, mother),
      }),
    ).rejects.toThrow(/no mailbox here yet/);
  });
});

it('the service and the phone make one entry and one name', () => {
  const { pass } = into(daughter, mother);
  expect(into(daughter).pass).toEqual(pass);
  expect(depositorEntry(hex(daughter), bytesToHex(pass))).toBe(peerEntry(daughter.publicKey, pass));
  expect(pairName(bytesToHex(pass))).toBe(peerName(pass));
  // Her mailbox for the daughter and the daughter's for her are two.
  const back = mailboxPass(mother, { recipient: daughter.publicKey, depositor: mother.publicKey });
  expect(back).not.toEqual(pass);
});

it("keeps the record that says she moved to a new key, with the rotation both keys signed", async () => {
  const movedTo = signRotation(motherSeed, seed(), { id: '01KMOVED00000000000000000A', at: new Date().toISOString() });
  const answer = await publish(mother, [hex(son)], {
    movedTo,
    updatedAt: new Date(Date.now() + 1_000).toISOString(),
  });
  expect(answer.status).toBe(200);
  expect((await recordOf(mother)).movedTo).toEqual(movedTo);
});
