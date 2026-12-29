import { describe, expect, it } from 'vitest';

import { bytesToHex, FULL_VIEW, randomBytes, sha256 } from '../src/deps.ts';
import { identityFromSeed, type DeviceIdentity } from '../src/identity.ts';
import { createLoopbackNetwork } from '../src/loopback.ts';
import { admitAny, runSession, type CataloguePort, type SessionOptions } from '../src/session.ts';
import { createMemoryStore } from '../src/store.ts';
import type { PeerStream } from '../src/transport.ts';

/**
 * The plugin catalogue between two phones (ADR-21 §7, *Built from 2026-10-25*): statements pass
 * both ways unread, and a module crosses only when it was asked for by digest and is that digest.
 */

const identityOf = (seed: number, deviceId: string): DeviceIdentity =>
  identityFromSeed(deviceId, new Uint8Array(32).fill(seed));
const patient = identityOf(1, 'device-patient');
const daughter = identityOf(2, 'device-daughter');

async function sync(
  a: Partial<SessionOptions>,
  b: Partial<SessionOptions>,
): Promise<[Awaited<ReturnType<typeof runSession>>, Awaited<ReturnType<typeof runSession>>]> {
  const network = createLoopbackNetwork();
  const left = network.join(patient.publicKey);
  const right = network.join(daughter.publicKey);
  const incoming = right.accept()[Symbol.asyncIterator]();
  const dialled = await left.connect(daughter.publicKey);
  const answered = (await incoming.next()).value as PeerStream;
  return Promise.all([
    runSession(dialled, {
      identity: patient,
      store: createMemoryStore(),
      view: FULL_VIEW,
      authors: true,
      admit: admitAny,
      ...a,
      isInitiator: true,
    }),
    runSession(answered, {
      identity: daughter,
      store: createMemoryStore(),
      view: FULL_VIEW,
      authors: true,
      admit: admitAny,
      ...b,
      isInitiator: false,
    }),
  ]);
}

interface Held {
  statements?: unknown[];
  modules?: Map<string, Uint8Array>;
  wants?: string[];
}

/** A catalogue in memory; `put` is what `putModule` was handed, digest and size. */
function port(held: Held = {}): CataloguePort & { readonly put: [string, number][] } {
  const statements = held.statements ?? [];
  const modules = held.modules ?? new Map<string, Uint8Array>();
  const put: [string, number][] = [];
  return {
    put,
    statements: async () => [...statements],
    wantedModules: async () => held.wants ?? [],
    readModule: async (digest) => modules.get(digest) ?? null,
    takeStatements: async (items) => {
      const kept = items.filter(
        (item) => !statements.some((had) => JSON.stringify(had) === JSON.stringify(item)),
      );
      statements.push(...kept);
      return kept.length;
    },
    putModule: async (digest, bytes) => {
      put.push([digest, bytes.length]);
      modules.set(digest, bytes);
      return true;
    },
  };
}

const digestOf = (bytes: Uint8Array) => bytesToHex(sha256(bytes));

describe('the catalogue between two phones', () => {
  it('passes statements both ways and a module that was asked for', async () => {
    const module = randomBytes(150_000);
    const digest = digestOf(module);
    const listing = { listing: { id: 'a' }, signer: 's', signature: 'x' };
    const revoked = { statement: { claim: 'revoked' }, signer: 's', signature: 'y' };
    const hers = port({ statements: [listing], wants: [digest] });
    const his = port({ statements: [revoked], modules: new Map([[digest, module]]) });

    const [fromHer, fromHim] = await sync({ catalogue: hers }, { catalogue: his });

    expect(fromHer.status).toBe('complete');
    expect(fromHim.status).toBe('complete');
    expect(fromHer.catalogue).toEqual({
      statementsSent: 1,
      statementsKept: 1,
      modulesSent: 0,
      modulesKept: 1,
    });
    expect(fromHim.catalogue.modulesSent).toBe(1);
    expect(hers.put).toEqual([[digest, module.length]]);
    expect(await hers.statements()).toContainEqual(revoked);
    expect(await his.statements()).toContainEqual(listing);
  });

  it('keeps no module it did not ask for, and none whose bytes are not the digest', async () => {
    const module = randomBytes(40_000);
    const digest = digestOf(module);
    const forged = randomBytes(40_000);
    // The sender holds other bytes under the digest asked for: it checks before sending, so
    // nothing goes. A receiver would check again, and the module host a third time.
    const liar = port({ modules: new Map([[digest, forged]]) });
    const asker = port({ wants: [digest] });
    const [fromAsker] = await sync({ catalogue: asker }, { catalogue: liar });
    expect(fromAsker.status).toBe('complete');
    expect(fromAsker.catalogue.modulesKept).toBe(0);
    expect(asker.put).toEqual([]);

    const holder = port({ modules: new Map([[digest, module]]) });
    const incurious = port();
    const [fromIncurious] = await sync({ catalogue: incurious }, { catalogue: holder });
    expect(fromIncurious.catalogue.modulesKept).toBe(0);
    expect(incurious.put).toEqual([]);
  });

  it('sends nothing of the catalogue to a phone that does not speak it', async () => {
    const hers = port({ statements: [{ listing: {} }], wants: ['ab'.repeat(32)] });
    const [fromHer, fromOld] = await sync({ catalogue: hers }, {});
    expect(fromHer.status).toBe('complete');
    expect(fromOld.status).toBe('complete');
    expect(fromHer.catalogue.statementsSent).toBe(0);
    expect(fromOld.catalogue).toEqual({
      statementsSent: 0,
      statementsKept: 0,
      modulesSent: 0,
      modulesKept: 0,
    });
  });

  it('packs many statements into several messages and drops an oversized one', async () => {
    const statements = Array.from({ length: 150 }, (_, index) => ({
      listing: { id: `p${index}`, padding: 'x'.repeat(900) },
    }));
    const huge = { listing: { padding: 'y'.repeat(50_000) } };
    const hers = port({ statements: [...statements, huge] });
    const his = port();
    const [fromHer, fromHim] = await sync({ catalogue: hers }, { catalogue: his });
    expect(fromHer.catalogue.statementsSent).toBe(150);
    expect(fromHim.catalogue.statementsKept).toBe(150);
  });
});
