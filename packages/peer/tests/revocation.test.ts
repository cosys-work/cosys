import { describe, expect, it } from 'vitest';

import { makeAttachments, makeEntries } from './fixtures.ts';
import { FULL_VIEW, ulid } from '../src/deps.ts';
import { identityFromSeed } from '../src/identity.ts';
import type { SyncEntry } from '../src/messages.ts';
import { createLoopbackNetwork } from '../src/loopback.ts';
import { glucoseBandView } from './health-views.ts';
import { createRevocation, applyRevocation, honourRevocations } from '../src/revocation.ts';
import { admitAny, runSession } from '../src/session.ts';
import { createMemoryStore } from '../src/store.ts';
import type { PeerStream } from '../src/transport.ts';

/**
 * ADR-16 §Spike item 2: how far a revocation actually reaches.
 *
 * The point of this suite is not that revocation works — it is to establish, by measurement,
 * exactly what disappears and what survives, so that §1's patient-facing sentence is written
 * from evidence rather than from optimism. Whatever survives here is what a patient has to be
 * told survives, in their own language, before they choose the mode.
 */

const patient = identityFromSeed('device-patient', new Uint8Array(32).fill(1));
const daughter = identityFromSeed('device-daughter', new Uint8Array(32).fill(2));

async function sync(a: ReturnType<typeof createMemoryStore>, b: ReturnType<typeof createMemoryStore>, view = FULL_VIEW) {
  const network = createLoopbackNetwork();
  const left = network.join(patient.publicKey);
  const right = network.join(daughter.publicKey);
  const incoming = right.accept()[Symbol.asyncIterator]();
  const dialled = await left.connect(daughter.publicKey);
  const answered = (await incoming.next()).value as PeerStream;
  return Promise.all([
    runSession(dialled, { identity: patient, store: a, view, isInitiator: true, authors: true, admit: admitAny }),
    runSession(answered, { identity: daughter, store: b, view: FULL_VIEW, isInitiator: false, authors: true, admit: admitAny }),
  ]);
}

describe('a revocation the patient chose the shape of', () => {
  it('stop_sending leaves the peer everything it already has', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 20 });
    const mine = createMemoryStore(rows);
    const hers = createMemoryStore();
    await sync(mine, hers);
    expect(hers.rows.size).toBe(20);

    const revocation = createRevocation(patient, {
      mode: 'stop_sending',
      scope: { deviceIds: [patient.deviceId] },
    });
    const report = await applyRevocation(hers, revocation);

    expect(report.removed).toBe(0);
    expect(hers.rows.size).toBe(20);
    // And the patient's own log records that they stopped, so the question is answerable later.
    mine.rows.set(revocation.id, revocation);
    expect([...mine.rows.values()].filter((row) => row.kind === 'revoke')).toHaveLength(1);
  });

  it('stop_and_remove destroys the rows in scope and the attachments they carried', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 30 });
    const files = makeAttachments(rows, { count: 3, bytesEach: 20_000 });
    const mine = createMemoryStore(rows);
    for (const file of files) {
      mine.blobs.set(file.meta.sha256, file.bytes);
      mine.meta.set(file.meta.id, file.meta);
    }
    const hers = createMemoryStore();
    await sync(mine, hers);
    expect(hers.rows.size).toBe(30);
    expect(hers.blobs.size).toBe(3);

    const revocation = createRevocation(patient, {
      mode: 'stop_and_remove',
      scope: { deviceIds: [patient.deviceId] },
    });
    const report = await applyRevocation(hers, revocation);

    expect(report.removed).toBe(30);
    expect(report.attachmentsRemoved).toBe(3);
    expect(hers.rows.size).toBe(0);
    // The lab report goes with the row that carried it, not left behind as an orphan blob.
    expect(hers.blobs.size).toBe(0);
  });

  it('removes only what the scope names, which is how a patient narrows it', async () => {
    const june = makeEntries({ deviceId: patient.deviceId, count: 10, startedAt: Date.UTC(2026, 5, 1) });
    const july = makeEntries({ deviceId: patient.deviceId, count: 10, startedAt: Date.UTC(2026, 6, 1), seed: 5 });
    const mine = createMemoryStore([...june, ...july]);
    const hers = createMemoryStore();
    await sync(mine, hers);
    expect(hers.rows.size).toBe(20);

    // "Everything before July." A period, which is one of the scopes §3 gives a grant.
    const report = await applyRevocation(
      hers,
      createRevocation(patient, {
        mode: 'stop_and_remove',
        scope: { deviceIds: [patient.deviceId], to: '2026-06-30T23:59:59Z' },
      }),
    );

    expect(report.removed).toBe(10);
    expect(report.kept).toBe(10);
    expect([...hers.rows.values()].every((row) => row.occurredAt > '2026-06-30')).toBe(true);
  });

  it('travels to a peer that was switched off when it was issued', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 12 });
    const mine = createMemoryStore(rows);
    const hers = createMemoryStore();
    await sync(mine, hers);
    expect(hers.rows.size).toBe(12);

    // The patient revokes while the daughter's phone is off. Nothing is delivered; the row sits
    // in the patient's log until the next session, exactly as any other entry would.
    const revocation = createRevocation(patient, {
      mode: 'stop_and_remove',
      scope: { deviceIds: [patient.deviceId], kinds: ['glucose'] },
    });
    mine.rows.set(revocation.id, revocation);

    const [, received] = await sync(mine, hers);

    expect(received.received.revoked).toBe(12);
    expect(hers.rows.size).toBe(1); // the revocation itself, kept as the reason the rest went
    expect([...hers.rows.values()][0]!.kind).toBe('revoke');
  });

  it('is honoured once, however many times it is delivered', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 8 });
    const mine = createMemoryStore(rows);
    const hers = createMemoryStore();
    await sync(mine, hers);

    const revocation = createRevocation(patient, {
      mode: 'stop_and_remove',
      scope: { deviceIds: [patient.deviceId], kinds: ['glucose'] },
    });
    mine.rows.set(revocation.id, revocation);
    const [, first] = await sync(mine, hers);
    expect(first.received.revoked).toBe(8);

    // The daughter writes something of her own, so there is a reason to sync again.
    for (const row of makeEntries({ deviceId: daughter.deviceId, count: 2, seed: 4 })) {
      hers.rows.set(row.id, row);
    }
    const [, second] = await sync(mine, hers);
    expect(second.received.revoked).toBe(0);
    expect(hers.rows.size).toBe(3); // the revocation and her own two rows
  });

  it('does not reach a copy the app never held', async () => {
    // The limit, asserted rather than asserted-away. Anything exported, screenshotted or
    // written down before the revocation arrived is outside every mechanism here, and §1's
    // second sentence says so to the patient before they choose.
    const rows = makeEntries({ deviceId: patient.deviceId, count: 5 });
    const mine = createMemoryStore(rows);
    const hers = createMemoryStore();
    await sync(mine, hers);

    const exportedLastWeek = [...hers.rows.values()].map((row) => ({ ...row }));

    await applyRevocation(
      hers,
      createRevocation(patient, {
        mode: 'stop_and_remove',
        scope: { deviceIds: [patient.deviceId] },
      }),
    );

    expect(hers.rows.size).toBe(0);
    expect(exportedLastWeek).toHaveLength(5);
    expect(exportedLastWeek[0]!.glucoseMgdl).toBeTypeOf('number');
  });

  it('a band peer loses its bands, which is all it ever had', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 15 });
    const mine = createMemoryStore(rows);
    const hers = createMemoryStore();
    await sync(mine, hers, glucoseBandView({ lowMgdl: 80, highMgdl: 180 }));
    expect([...hers.rows.values()].every((row) => row.kind === 'view:glucose_band')).toBe(true);

    const report = await applyRevocation(
      hers,
      createRevocation(patient, {
        mode: 'stop_and_remove',
        scope: { deviceIds: [patient.deviceId], kinds: ['view:glucose_band'] },
      }),
    );
    expect(report.removed).toBe(15);
    expect(hers.rows.size).toBe(0);
  });
});

/**
 * The same defect on the other schema, and the asymmetry it exposed (ADR-18 §Found while
 * writing this, defect 2).
 *
 * A grant's `kinds` filters the patient's own log, so it is typed against `ENTRY_KINDS`. A
 * revocation's `kinds` is evaluated by the *receiver*, against rows the receiver holds — and on
 * a band peer those rows are `view:glucose_band`, not `glucose`. So the two vocabularies are
 * genuinely different, and the revocation's is the wider one.
 *
 * Typing them surfaced a second thing, which is the last test here: a patient who says "stop
 * sharing my glucose readings" is not thinking about which view each peer was on, and a scope
 * that only matched the literal kind removed nothing from exactly the peers the narrowest views
 * were built for.
 */
describe('the kinds a revocation names', () => {
  it('refuses a kind that is neither an entry kind nor a view', () => {
    expect(() =>
      createRevocation(patient, {
        mode: 'stop_and_remove',
        // The typo is the point. A scope's kinds are the substrate's strings since 2026-10-22, so
        // the schema, asking the registry, is what catches it.
        scope: { deviceIds: [patient.deviceId], kinds: ['glucse'] },
      }),
    ).toThrow();
  });

  it('accepts a view kind, which is what a band peer actually holds', () => {
    expect(() =>
      createRevocation(patient, {
        mode: 'stop_and_remove',
        scope: { deviceIds: [patient.deviceId], kinds: ['view:glucose_band'] },
      }),
    ).not.toThrow();
  });

  it('reaches a band peer when the patient names the kind they recorded, not the one it became', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 15 });
    const mine = createMemoryStore(rows);
    const hers = createMemoryStore();
    await sync(mine, hers, glucoseBandView({ lowMgdl: 80, highMgdl: 180 }));
    const bands = [...hers.rows.values()].filter((row) => row.kind === 'view:glucose_band').length;
    expect(bands).toBeGreaterThan(0);

    // The patient said "glucose". Her daughter's phone holds `view:glucose_band` rows, which is
    // a fact about the projection the patient chose months earlier and has no reason to recall.
    const report = await applyRevocation(
      hers,
      createRevocation(patient, {
        mode: 'stop_and_remove',
        scope: { deviceIds: [patient.deviceId], kinds: ['glucose'] },
      }),
    );

    expect(report.removed).toBe(bands);
    expect([...hers.rows.values()].some((row) => row.kind === 'view:glucose_band')).toBe(false);
  });

  it('does not widen a scope: naming one kind still leaves the other kinds alone', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 15 });
    const first = rows[0]!;
    const medicine: SyncEntry = {
      ...first,
      // A literal id rather than one derived from `first.id`. The derived version replaced the
      // last character with `Z`, which is a legal Crockford base32 digit — so on the runs where
      // the fixture's ULID already ended in `Z` the two rows shared an id, the store kept one,
      // and the test failed about once in thirty-two for a reason that had nothing to do with
      // revocation.
      id: '01K00000000MEDJCATJPNRPW01',
      kind: 'medication',
      payload: JSON.stringify({ name: 'metformin', taken: true }),
      glucoseMgdl: null,
    };
    const mine = createMemoryStore([...rows, medicine]);
    const hers = createMemoryStore();
    await sync(mine, hers, FULL_VIEW);
    expect(hers.rows.size).toBe(16);

    const report = await applyRevocation(
      hers,
      createRevocation(patient, {
        mode: 'stop_and_remove',
        scope: { deviceIds: [patient.deviceId], kinds: ['glucose'] },
      }),
    );

    expect(report.removed).toBe(15);
    expect([...hers.rows.values()].map((row) => row.kind)).toEqual(['medication']);
  });
});

describe('a revocation, honoured more than once (the review of PR #121, 2026-10-16)', () => {
  const removing = (at?: number) =>
    createRevocation(
      patient,
      { mode: 'stop_and_remove', scope: { deviceIds: [patient.deviceId] } },
      at,
    );

  it('is applied on a re-delivery, so a run that died before removing still removes', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 8 });
    const revocation = removing();
    // The revocation landed, and the run ended before it was acted on.
    const hers = createMemoryStore([...rows, revocation]);

    // Re-delivered, as the mailbox does when it collects a frame again: here the receiver asks
    // from below the revocation, so the sender sends the row it already holds.
    const network = createLoopbackNetwork();
    const left = network.join(patient.publicKey);
    const right = network.join(daughter.publicKey);
    const incoming = right.accept()[Symbol.asyncIterator]();
    const dialled = await left.connect(daughter.publicKey);
    const answered = (await incoming.next()).value as PeerStream;
    const [, again] = await Promise.all([
      runSession(dialled, { identity: patient, store: createMemoryStore([revocation]), view: FULL_VIEW, isInitiator: true, authors: true, admit: admitAny }),
      runSession(answered, {
        identity: daughter,
        store: { ...hers, cursors: async () => [{ deviceId: patient.deviceId, lastUlid: rows[rows.length - 1]!.id }] },
        view: FULL_VIEW,
        isInitiator: false,
        authors: false, admit: admitAny,
      }),
    ]);
    expect(again.received.skipped).toBe(1);
    expect(again.received.revoked).toBe(8);
    expect([...hers.rows.values()].map((row) => row.kind)).toEqual(['revoke']);
  });

  it('folds over held revocations, removes nothing twice, and leaves later rows alone', async () => {
    const before = makeEntries({ deviceId: patient.deviceId, count: 5, startedAt: Date.UTC(2026, 5, 1) });
    const revocation = removing(Date.UTC(2026, 6, 1));
    const after = makeEntries({ deviceId: patient.deviceId, count: 4, startedAt: Date.UTC(2026, 7, 1), seed: 3 });
    const hers = createMemoryStore([...before, revocation, ...after]);

    expect(await honourRevocations(hers, hers.rows.values())).toEqual({ removed: 5, attachmentsRemoved: 0, honoured: [revocation.id] });
    expect(await honourRevocations(hers, hers.rows.values())).toEqual({ removed: 0, attachmentsRemoved: 0, honoured: [revocation.id] });
    expect(hers.rows.size).toBe(5);
  });

  // PLAN M50-10: the bound above removes nothing twice only while no row older than the farewell
  // comes again, and after she pairs again her history does. One honoured is passed over.
  it('passes over a revocation already honoured, so her history sent again after a re-pair stays', async () => {
    const before = makeEntries({ deviceId: patient.deviceId, count: 5, startedAt: Date.UTC(2026, 5, 1) });
    const revocation = removing(Date.UTC(2026, 6, 1));
    const hers = createMemoryStore([...before, revocation]);
    const first = await honourRevocations(hers, hers.rows.values());
    expect(first).toEqual({ removed: 5, attachmentsRemoved: 0, honoured: [revocation.id] });

    await hers.applyRows(before);
    expect(await honourRevocations(hers, hers.rows.values(), { honoured: new Set(first.honoured) })).toEqual({ removed: 0, attachmentsRemoved: 0, honoured: [] });
    expect(hers.rows.size).toBe(6);
  });

  it('never reaches a clinic’s row or the holder’s own, whatever ids it names', async () => {
    const theirs = makeEntries({ deviceId: patient.deviceId, count: 3, startedAt: Date.UTC(2026, 5, 1) });
    const own = makeEntries({ deviceId: daughter.deviceId, count: 2, startedAt: Date.UTC(2026, 5, 2), seed: 4 });
    const clinic: SyncEntry = { ...theirs[0]!, id: ulid(Date.UTC(2026, 4, 1)), kind: 'clinic:ack', deviceId: 'clinic-device' };
    const hers = createMemoryStore([...theirs, ...own, clinic]);
    const report = await applyRevocation(
      hers,
      createRevocation(patient, {
        mode: 'stop_and_remove',
        scope: { deviceIds: [patient.deviceId, daughter.deviceId, 'clinic-device'] },
      }),
      { holderDeviceId: daughter.deviceId },
    );
    expect(report.removed).toBe(3);
    expect(hers.rows.has(clinic.id)).toBe(true);
    expect(own.every((row) => hers.rows.has(row.id))).toBe(true);
  });
});
