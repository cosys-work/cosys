import { describe, expect, it } from 'vitest';

import { makeAttachments, makeEntries } from './fixtures.ts';
import { bytesToHex, ulid } from '../src/deps.ts';
import {
  createErasureRequest,
  ERASURE_ANSWER_DAYS,
  erasureRequestDigest,
  erasureRoute,
  heldRequestId,
  holdErasure,
  honourErasure,
  pendingErasures,
  readErasureHeld,
  readErasureReceipt,
  readErasureRequest,
  receiptRoute,
  resolveErasures,
} from '../src/erasure.ts';
import { createGrant, grantView } from '../src/grants.ts';
import { identityFromSeed } from '../src/identity.ts';
import type { SyncEntry } from '../src/messages.ts';
import { createRevocation, applyRevocation } from '../src/revocation.ts';
import { chunksOf, createMemoryStore, type PeerStore } from '../src/store.ts';

/**
 * ADR-17 §3, §4, §6: the request, the answer, and what each is worth.
 *
 * The end-to-end run against a clinic-shaped peer is `clinic.test.ts`. This file is the parts:
 * that a request is the patient's and nobody else's, that a receipt is bound to the request it
 * answers, and that a holder that could do only part of the job says so.
 */

const patient = identityFromSeed('device-patient', new Uint8Array(32).fill(1));
const daughter = identityFromSeed('device-daughter', new Uint8Array(32).fill(2));
const stranger = identityFromSeed('device-stranger', new Uint8Array(32).fill(9));
const patientKey = bytesToHex(patient.publicKey);
const daughterKey = bytesToHex(daughter.publicKey);

const INSTALL = { holder: 'install', software: 'tapp/test' } as const;
const DAY = 24 * 60 * 60 * 1000;

function holding(count = 10) {
  const rows = makeEntries({ deviceId: patient.deviceId, count });
  return { rows, store: createMemoryStore(rows) };
}

const everything = () => ({ deviceIds: [patient.deviceId] });

describe('an erasure request', () => {
  it('is signed by the patient, and verifies against the key it names', () => {
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    const asked = readErasureRequest(request);
    expect(asked?.requester).toBe(patientKey);
    expect(asked?.peer).toBe(daughterKey);
    expect(request.kind).toBe('erasure_request');
    expect(request.deviceId).toBe(patient.deviceId);
  });

  it('carries no reason and no free text (§3)', () => {
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    expect(Object.keys(JSON.parse(request.payload)).sort()).toEqual([
      'peer',
      'requestedAt',
      'requester',
      'scope',
      'signature',
    ]);
  });

  it('stops verifying the moment anything in it is changed', () => {
    const request = createErasureRequest(patient, {
      peer: daughterKey,
      scope: { deviceIds: [patient.deviceId], kinds: ['glucose'] },
    });
    const payload = JSON.parse(request.payload);

    // Widened after signing: every kind rather than glucose.
    const widened = { ...request, payload: JSON.stringify({ ...payload, scope: everything() }) };
    expect(readErasureRequest(widened)).toBeNull();

    // Moved to another row. The replacement character must differ from the one it replaces:
    // with a fixed `Z` this case passed the untouched id through one run in 32, whenever the
    // ULID's random tail already ended in Z.
    const last = request.id.slice(-1) === 'Z' ? 'Y' : 'Z';
    expect(readErasureRequest({ ...request, id: `${request.id.slice(0, -1)}${last}` })).toBeNull();

    // Re-addressed to a different holder.
    const readdressed = { ...request, payload: JSON.stringify({ ...payload, peer: 'e'.repeat(64) }) };
    expect(readErasureRequest(readdressed)).toBeNull();
  });

  it('cannot be written in the patient’s name by somebody else', () => {
    // A stranger signs with their own key and claims to be the patient.
    const forged = createErasureRequest(stranger, { peer: daughterKey, scope: everything() });
    const payload = JSON.parse(forged.payload);
    const impersonating = {
      ...forged,
      payload: JSON.stringify({ ...payload, requester: patientKey }),
    };
    expect(readErasureRequest(impersonating)).toBeNull();
  });

  it('survives a round trip through JSON with its keys in another order', () => {
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    const payload = JSON.parse(request.payload) as Record<string, unknown>;
    const reordered = Object.fromEntries(Object.entries(payload).reverse());
    expect(readErasureRequest({ ...request, payload: JSON.stringify(reordered) })).not.toBeNull();
  });
});

describe('honouring one', () => {
  it('removes the rows in scope and signs a receipt saying so', async () => {
    const { store } = holding(10);
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });

    const receipt = await honourErasure(store, request, daughter, INSTALL);
    const said = readErasureReceipt(receipt, request);

    expect(store.rows.size).toBe(0);
    expect(said).toMatchObject({
      peer: daughterKey,
      requester: patientKey,
      requestId: request.id,
      requestHash: erasureRequestDigest(request),
      holder: 'install',
      outcome: 'complete',
      rowsRemoved: 10,
      rowsRemaining: 0,
      beyondReach: 'exports, copies and anything written down',
    });
    // An install keeps no backups, so it has no window to state (§5).
    expect(said?.backups).toBeUndefined();
    expect(receipt.deviceId).toBe(daughter.deviceId);
  });

  it('removes the attachments the rows carried, and counts them', async () => {
    const { rows, store } = holding(10);
    for (const file of makeAttachments(rows, { count: 2, bytesEach: 1_000 })) {
      store.blobs.set(file.meta.sha256, file.bytes);
      store.meta.set(file.meta.id, file.meta);
    }
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    const said = readErasureReceipt(await honourErasure(store, request, daughter, INSTALL), request);
    expect(said?.attachmentsRemoved).toBe(2);
    expect(store.blobs.size).toBe(0);
  });

  it('honours a period and a kind, and reads the scope as it was sent', async () => {
    const { rows, store } = holding(12);
    const cut = rows[5]!.occurredAt;
    const request = createErasureRequest(patient, {
      peer: daughterKey,
      scope: { deviceIds: [patient.deviceId], kinds: ['glucose'], to: cut },
    });
    const said = readErasureReceipt(await honourErasure(store, request, daughter, INSTALL), request);
    expect(said?.rowsRemoved).toBe(6);
    expect(store.rows.size).toBe(6);
    expect(said?.scope).toEqual({ deviceIds: [patient.deviceId], kinds: ['glucose'], to: cut });
  });

  it('never removes rows another author wrote, whatever the request names', async () => {
    const mine = makeEntries({ deviceId: patient.deviceId, count: 4 });
    const theirs = makeEntries({ deviceId: 'device-brother', count: 3, seed: 5, startedAt: Date.UTC(2026, 4, 1) });
    const store = createMemoryStore([...mine, ...theirs]);
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    await honourErasure(store, request, daughter, INSTALL);
    expect([...store.rows.values()].map((row) => row.deviceId)).toEqual(
      theirs.map(() => 'device-brother'),
    );
  });

  it('refuses a request addressed to a different holder', async () => {
    const { store } = holding(3);
    const request = createErasureRequest(patient, { peer: 'e'.repeat(64), scope: everything() });
    await expect(honourErasure(store, request, daughter, INSTALL)).rejects.toThrow(/another holder/);
    expect(store.rows.size).toBe(3);
  });

  it('keeps the request itself, and the receipt, out of any later removal', async () => {
    // ADR-17 §3: the request is on the log so the patient can see every erasure they asked
    // for. A later `stop_and_remove` with no kinds would once have taken it with the rows.
    const { store } = holding(3);
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    await store.applyRows([request]);
    const receipt = await honourErasure(store, request, daughter, INSTALL);
    await store.applyRows([receipt]);

    await applyRevocation(
      store,
      createRevocation(patient, { mode: 'stop_and_remove', scope: everything() }),
    );
    await applyRevocation(
      store,
      createRevocation(daughter, { mode: 'stop_and_remove', scope: { deviceIds: [daughter.deviceId] } }),
    );
    expect([...store.rows.values()].map((row) => row.kind).sort()).toEqual([
      'erasure_receipt',
      'erasure_request',
    ]);
  });
});

describe('a holder that could do only part of it (§6)', () => {
  /** A store whose removal stops after the first `keep` rows it is asked about survive. */
  function stubborn(inner: ReturnType<typeof createMemoryStore>, spare: number): PeerStore {
    return {
      ...inner,
      async removeRows(predicate) {
        const doomed = [...inner.rows.values()].filter(predicate).slice(spare);
        const ids = new Set(doomed.map((row) => row.id));
        const result = await inner.removeRows((row) => ids.has(row.id));
        return { ...result, attachmentsLeft: 1 };
      },
    };
  }

  it('sends a partial receipt that says what is left, rather than none', async () => {
    const { store } = holding(8);
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    const receipt = await honourErasure(stubborn(store, 3), request, daughter, INSTALL);
    const said = readErasureReceipt(receipt, request);
    expect(said).toMatchObject({
      outcome: 'partial',
      rowsRemoved: 5,
      rowsRemaining: 3,
      attachmentsRemaining: 1,
    });
  });

  it('still answers when the store throws partway', async () => {
    const { store } = holding(4);
    const broken: PeerStore = {
      ...store,
      async removeRows() {
        throw new Error('disk full');
      },
    };
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    const said = readErasureReceipt(await honourErasure(broken, request, daughter, INSTALL), request);
    expect(said).toMatchObject({ outcome: 'partial', rowsRemoved: 0, rowsRemaining: 4 });
  });
});

describe('a receipt, read against its request', () => {
  it('is refused when it names a different request, requester or holder', async () => {
    const { store } = holding(2);
    const first = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    const second = createErasureRequest(patient, { peer: daughterKey, scope: everything() }, Date.now() + 1000);
    const receipt = await honourErasure(store, first, daughter, INSTALL);

    expect(readErasureReceipt(receipt, first)).not.toBeNull();
    // Re-pointed at a different ask: the id and the digest both stop matching.
    expect(readErasureReceipt(receipt, second)).toBeNull();

    const payload = JSON.parse(receipt.payload);
    const inflated = { ...receipt, payload: JSON.stringify({ ...payload, rowsRemoved: 999 }) };
    expect(readErasureReceipt(inflated, first)).toBeNull();
  });

  it('is refused when somebody other than the addressed holder signed it', async () => {
    const { store } = holding(2);
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    // The stranger honours a request that was not addressed to them by pretending it was.
    const toStranger = createErasureRequest(patient, {
      peer: bytesToHex(stranger.publicKey),
      scope: everything(),
    });
    const theirs = await honourErasure(store, toStranger, stranger, INSTALL);
    expect(readErasureReceipt(theirs, request)).toBeNull();
  });
});

describe('what a holder still owes', () => {
  it('is every verified request addressed to it with no answer yet, and nothing after one', async () => {
    const { store } = holding(3);
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    const rows: SyncEntry[] = [request];
    const trusted = (key: string) => key === patientKey;

    expect(pendingErasures(rows, daughterKey, trusted)).toEqual([request]);
    rows.push(await honourErasure(store, request, daughter, INSTALL));
    // Re-delivery of the same request is owed nothing, so it removes nothing further.
    expect(pendingErasures([...rows, request], daughterKey, trusted)).toEqual([]);
  });

  it('ignores a request from somebody the holder does not keep a record for', () => {
    const fromStranger = createErasureRequest(stranger, { peer: daughterKey, scope: everything() });
    expect(pendingErasures([fromStranger], daughterKey, (key) => key === patientKey)).toEqual([]);
  });
});

describe('where a request stands, for the patient', () => {
  it('is waiting, then answered, and overdue only after seven days of nothing', async () => {
    const now = Date.UTC(2026, 8, 23, 6, 0, 0);
    const { store } = holding(2);
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() }, now);

    expect(resolveErasures([request], { requester: patientKey, now })[0]?.status).toBe('waiting');
    expect(
      resolveErasures([request], { requester: patientKey, now: now + ERASURE_ANSWER_DAYS * DAY + 1 })[0]
        ?.status,
    ).toBe('overdue');

    const receipt = await honourErasure(store, request, daughter, INSTALL, now + DAY);
    const [state] = resolveErasures([request, receipt], { requester: patientKey, now: now + 30 * DAY });
    expect(state?.status).toBe('answered');
    expect(state?.receipt?.payload.rowsRemoved).toBe(2);
  });

  it('does not count an answer that does not verify', async () => {
    const { store } = holding(2);
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    const receipt = await honourErasure(store, request, daughter, INSTALL);
    const payload = JSON.parse(receipt.payload);
    const forged = { ...receipt, payload: JSON.stringify({ ...payload, rowsRemaining: 0, rowsRemoved: 50 }) };
    expect(resolveErasures([request, forged], { requester: patientKey })[0]?.status).toBe('waiting');
  });
});

describe('a holder’s word that it holds a request (ADR-17 §9 item 4 as amended 2026-12-17; PLAN M67-3)', () => {
  const now = Date.UTC(2026, 11, 17, 6, 0, 0);

  it('is signed by the addressed holder, names the request by id and digest, and verifies', () => {
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() }, now);
    const held = holdErasure(request, daughter, now + 1);
    expect(held).toMatchObject({ kind: 'erasure_held', deviceId: daughter.deviceId, source: 'system' });
    expect(heldRequestId(held)).toBe(request.id);
    expect(readErasureHeld(held, request)).toMatchObject({
      peer: daughterKey,
      requester: patientKey,
      requestId: request.id,
      requestHash: erasureRequestDigest(request),
    });
  });

  it('cannot be signed by a holder the request was not addressed to, nor forged or re-pointed', () => {
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() }, now);
    expect(() => holdErasure(request, stranger, now)).toThrow(/another holder/);
    const held = holdErasure(request, daughter, now + 1);
    const payload = JSON.parse(held.payload);
    // Signed by a stranger with the daughter's key named in it.
    const byStranger = holdErasure(createErasureRequest(patient, { peer: bytesToHex(stranger.publicKey), scope: everything() }, now), stranger, now);
    const forged = { ...held, payload: JSON.stringify({ ...payload, signature: JSON.parse(byStranger.payload).signature }) };
    expect(readErasureHeld(forged, request)).toBeNull();
    // Pointed at another request of hers.
    const other = createErasureRequest(patient, { peer: daughterKey, scope: { deviceIds: [patient.deviceId], kinds: ['glucose'] } }, now + 2);
    expect(readErasureHeld(held, other)).toBeNull();
    // Moved to another row.
    expect(readErasureHeld({ ...held, occurredAt: new Date(now + 5).toISOString() }, request)).toBeNull();
  });

  it('turns waiting into delivered and never into answered; an answer and seven days still win', async () => {
    const { store } = holding(2);
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() }, now);
    const held = holdErasure(request, daughter, now + 1);
    const at = (rows: readonly SyncEntry[], when: number) =>
      resolveErasures(rows, { requester: patientKey, now: when })[0];

    expect(at([request], now + DAY)?.status).toBe('waiting');
    expect(at([request, held], now + DAY)).toMatchObject({ status: 'delivered', receipt: null, held: { row: held } });
    // Held is not answered: the holder still owes the receipt.
    expect(pendingErasures([request, held], daughterKey, () => true)).toEqual([request]);
    expect(at([request, held], now + ERASURE_ANSWER_DAYS * DAY + 1)?.status).toBe('overdue');
    const receipt = await honourErasure(store, request, daughter, INSTALL, now + DAY);
    expect(at([request, held, receipt], now + 30 * DAY)?.status).toBe('answered');
  });

  it('counts only one that verifies, and keeps the earliest of several desks’', () => {
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() }, now);
    const held = holdErasure(request, daughter, now + 1);
    const payload = JSON.parse(held.payload);
    const tampered = { ...held, payload: JSON.stringify({ ...payload, requester: daughterKey }) };
    expect(resolveErasures([request, tampered], { requester: patientKey, now })[0]?.status).toBe('waiting');
    // A second desk of the same holder signs with the same key under its own device id.
    const deskB = identityFromSeed('device-daughter-b', new Uint8Array(32).fill(2));
    const later = holdErasure(request, deskB, now + 10);
    expect(resolveErasures([request, later, held], { requester: patientKey, now })[0]?.held?.row.id).toBe(held.id);
  });
});

describe('how each travels', () => {
  it('sends a request to the holder it names, even after the share ended', () => {
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    const toSomebodyElse = createErasureRequest(patient, { peer: 'e'.repeat(64), scope: everything() });
    const route = erasureRoute(daughterKey, null);
    expect(route.project(request)).toBe(request);
    expect(route.project(toSomebodyElse)).toBeNull();
    // And nothing else: with no grant in force, the request is all that goes.
    expect(route.project(makeEntries({ deviceId: patient.deviceId, count: 1 })[0]!)).toBeNull();
  });

  it('leaves the grant’s own decisions alone for every other row', () => {
    const grant = createGrant(patient, { peer: daughterKey, view: 'full', attachments: false });
    const view = erasureRoute(daughterKey, grantView(JSON.parse(grant.payload)));
    const reading = makeEntries({ deviceId: patient.deviceId, count: 1 })[0]!;
    expect(view.project(reading)).toEqual(reading);
    expect(view.project(grant)).toBeNull();
    expect(view.name).toBe('grant:full');
  });

  it('never sends a holder again what it was asked to erase, and still sends what came after', () => {
    const grant = createGrant(patient, { peer: daughterKey, view: 'full', attachments: false });
    const [before] = makeEntries({ deviceId: patient.deviceId, count: 1 });
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    const [after] = makeEntries({ deviceId: patient.deviceId, count: 1, startedAt: Date.now() + DAY });
    const elsewhere = createErasureRequest(patient, { peer: 'e'.repeat(64), scope: everything() });

    const view = erasureRoute(daughterKey, grantView(JSON.parse(grant.payload)), [request, elsewhere]);
    expect(view.project(before!)).toBeNull();
    expect(view.project(after!)).toEqual(after);
    // A request to somebody else says nothing about what this peer may be sent.
    expect(erasureRoute(daughterKey, grantView(JSON.parse(grant.payload)), [elsewhere]).project(before!)).toEqual(
      before,
    );
  });

  it('sends a holder’s receipts to the requester they answer and to nobody else', async () => {
    const { store } = holding(1);
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    const receipt = await honourErasure(store, request, daughter, INSTALL);
    expect(receiptRoute(patientKey, daughter.deviceId).project(receipt)).toBe(receipt);
    expect(receiptRoute('e'.repeat(64), daughter.deviceId).project(receipt)).toBeNull();
    // A receipt some other device wrote is not this holder's to forward.
    expect(receiptRoute(patientKey, 'device-other').project(receipt)).toBeNull();
  });
});

describe('what a clinic archive kept (ADR-20 §9, 2026-10-02)', () => {
  const clinic = identityFromSeed('clinic-device', new Uint8Array(32).fill(4));
  const clinicKey = bytesToHex(clinic.publicKey);
  const ARCHIVE = { holder: 'archive', software: 'tapp-clinic/test', backups: { retentionDays: 30 } } as const;
  const KEPT = { categories: ['clinic_rows', 'pairing_record', 'consent', 'audit_log'] as const, clinicRows: 3, retentionYears: 5 };

  it('is named in the receipt and covered by its signature', async () => {
    const { store } = holding();
    const request = createErasureRequest(patient, { peer: clinicKey, scope: everything() });
    const receipt = await honourErasure(store, request, clinic, { ...ARCHIVE, kept: { ...KEPT, categories: [...KEPT.categories] } });
    expect(readErasureReceipt(receipt, request)?.kept).toEqual({ ...KEPT, categories: [...KEPT.categories] });

    // Shortened after signing: a clinic claiming it kept less than it signed for.
    const payload = JSON.parse(receipt.payload);
    const shortened = { ...receipt, payload: JSON.stringify({ ...payload, kept: { ...payload.kept, retentionYears: 50 } }) };
    expect(readErasureReceipt(shortened, request)).toBeNull();
    const dropped = { ...receipt, payload: JSON.stringify({ ...payload, kept: undefined }) };
    expect(readErasureReceipt(dropped, request)).toBeNull();
  });

  it('is absent from a receipt that keeps nothing, which still verifies as it always did', async () => {
    const { store } = holding();
    const request = createErasureRequest(patient, { peer: clinicKey, scope: everything() });
    const receipt = await honourErasure(store, request, clinic, ARCHIVE);
    const read = readErasureReceipt(receipt, request);
    expect(read).not.toBeNull();
    expect(read?.kept).toBeUndefined();
  });

  it('is refused on an install receipt, and under the five years', async () => {
    const { store } = holding();
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    const receipt = await honourErasure(store, request, daughter, INSTALL);
    const payload = JSON.parse(receipt.payload);
    const claimed = { ...receipt, payload: JSON.stringify({ ...payload, kept: KEPT }) };
    expect(readErasureReceipt(claimed, request)).toBeNull();
    await expect(
      honourErasure(holding().store, createErasureRequest(patient, { peer: clinicKey, scope: everything() }), clinic, {
        ...ARCHIVE,
        kept: { ...KEPT, categories: [...KEPT.categories], retentionYears: 4 },
      }),
    ).rejects.toThrow();
  });
});

describe('what an erasure never reaches (the review of PR #121, 2026-10-16)', () => {
  it('keeps the clinic’s signed rows and the holder’s own, whatever device ids the request names', async () => {
    const { rows, store } = holding(4);
    const clinic: SyncEntry = { ...rows[0]!, id: ulid(Date.UTC(2026, 4, 1)), kind: 'clinic:ack', deviceId: 'clinic-device' };
    const own = makeEntries({ deviceId: daughter.deviceId, count: 2, seed: 6 });
    await store.applyRows([clinic, ...own]);
    // What an unmodified patient app used to send: the clinic's device was in her own log.
    const request = createErasureRequest(patient, {
      peer: daughterKey,
      scope: { deviceIds: [patient.deviceId, 'clinic-device', daughter.deviceId] },
    });
    const receipt = await honourErasure(store, request, daughter, INSTALL);
    expect(readErasureReceipt(receipt, request)?.rowsRemoved).toBe(4);
    expect(store.rows.has(clinic.id)).toBe(true);
    expect(own.every((row) => store.rows.has(row.id))).toBe(true);
  });
});

describe('what a receipt claims (the review of cosys #49)', () => {
  const answers = (count: number) =>
    Array.from({ length: count }, (_, n) =>
      n === count - 1
        ? { artifact: `m${n}`, kind: 'derived:model', action: 'retired' as const, retrainBy: '2027-03-01T00:00:00.000Z' }
        : { artifact: `a${n}`, kind: 'derived:aggregate', action: 'rebuilt' as const },
    );
  const edited = (receipt: SyncEntry, change: object): SyncEntry => ({
    ...receipt,
    payload: JSON.stringify({ ...JSON.parse(receipt.payload), ...change }),
  });

  it('signs what it says of derived artifacts, and the log blind', async () => {
    const { store } = holding(2);
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    const receipt = await honourErasure(store, request, daughter, { holder: 'archive', software: 't', backups: { retentionDays: 1 }, derived: answers(2) });
    expect(readErasureReceipt(receipt, request)?.derived).toHaveLength(2);
    for (const change of [
      { derived: undefined },
      { derived: answers(1) },
      { derived: answers(2).reverse().slice(1) },
      { derivedMore: 3 },
      { blind: 'd'.repeat(64) },
    ])
      expect(readErasureReceipt(edited(receipt, change), request)).toBeNull();
  });

  it('names 64 of them, retired models first, and counts the rest', async () => {
    const { store } = holding(2);
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    const said = readErasureReceipt(
      await honourErasure(store, request, daughter, { ...INSTALL, derived: answers(100) }),
      request,
    );
    expect(said?.outcome).toBe('complete');
    expect(said?.derived).toHaveLength(64);
    expect(said?.derived?.[0]?.action).toBe('retired');
    expect(said?.derivedMore).toBe(36);
  });

  it('removes nothing when it could not be written', async () => {
    const { store } = holding(3);
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    const bad = [{ artifact: 'a', kind: 'not a kind', action: 'rebuilt' as const }];
    await expect(honourErasure(store, request, daughter, { ...INSTALL, derived: bad })).rejects.toThrow();
    expect(store.rows.size).toBe(3);
  });

  it('is partial when the rows went and the store threw before saying what became of their files', async () => {
    const { rows, store } = holding(3);
    for (const { meta, bytes } of makeAttachments(rows, { count: 1, bytesEach: 10 }))
      await store.putAttachment(meta, chunksOf(bytes));
    const broken: PeerStore = {
      ...store,
      async removeRows(predicate) {
        await store.removeRows(predicate);
        throw new Error('disk full');
      },
    };
    const request = createErasureRequest(patient, { peer: daughterKey, scope: everything() });
    const said = readErasureReceipt(await honourErasure(broken, request, daughter, INSTALL), request);
    expect(said).toMatchObject({ outcome: 'partial', rowsRemaining: 0, attachmentsRemaining: 1 });
  });
});
