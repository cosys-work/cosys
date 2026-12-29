import { describe, expect, it } from 'vitest';

import { makeAttachments, makeEntries } from './fixtures.ts';
import { bytesToHex, concatBytes, fromUtf8, FULL_VIEW, randomBytes, sha256, ulid } from '../src/deps.ts';
import { identityFromSeed, type DeviceIdentity } from '../src/identity.ts';
import { createLoopbackNetwork } from '../src/loopback.ts';
import { MESSAGE_TYPE, type SyncEntry } from '../src/messages.ts';
import { glucoseBandView } from './health-views.ts';
import { admitAny, runSession, type SessionOptions } from '../src/session.ts';
import { signRelayOffer } from '../src/relay-offer.ts';
import { createRevocation } from '../src/revocation.ts';
import { chunksOf, createMemoryStore } from '../src/store.ts';
import type { PeerStream } from '../src/transport.ts';

/**
 * ADR-14 §Decision's test, minus the parts that need a carrier.
 *
 * > "Pair by scanning a QR. Stream 1 000 fixture entries and 20 attachments (~30 MB) in both
 * > directions. Kill the app mid-transfer, relaunch, resume. Put one phone in airplane mode
 * > for ten minutes and confirm the other side's queued entries arrive on reconnect."
 *
 * Everything in that paragraph except the QR, the carriers and the ten minutes is a property
 * of the protocol rather than of the network, and every one of those properties is decidable
 * here in milliseconds. What is left for the handsets is what the ADR said was left for them:
 * NAT, FFI, battery and RAM.
 */

const identityOf = (seed: number, deviceId: string): DeviceIdentity =>
  identityFromSeed(deviceId, new Uint8Array(32).fill(seed));

const patient = identityOf(1, 'device-patient');
const daughter = identityOf(2, 'device-daughter');

interface Pairing {
  readonly network: ReturnType<typeof createLoopbackNetwork>;
  sync(options: {
    readonly a: Omit<SessionOptions, 'isInitiator'>;
    readonly b: Omit<SessionOptions, 'isInitiator'>;
    readonly tap?: (bytes: Uint8Array) => void;
  }): Promise<[Awaited<ReturnType<typeof runSession>>, Awaited<ReturnType<typeof runSession>>]>;
}

/** Two devices that have already paired: the QR is out of scope of this layer, by design. */
function pair(): Pairing {
  const network = createLoopbackNetwork();
  const left = network.join(patient.publicKey);
  const right = network.join(daughter.publicKey);

  return {
    network,
    async sync({ a, b, tap }) {
      const incoming = right.accept()[Symbol.asyncIterator]();
      const dialled = await left.connect(daughter.publicKey);
      const answered = (await incoming.next()).value as PeerStream;

      const watched: PeerStream = tap
        ? { ...dialled, send: async (bytes) => { tap(bytes); await dialled.send(bytes); } }
        : dialled;

      return Promise.all([
        runSession(watched, { ...a, isInitiator: true, authors: true }),
        runSession(answered, { ...b, isInitiator: false, authors: true }),
      ]);
    },
  };
}

describe('a session between two paired devices', () => {
  it('tells the peer of this device\'s relay, and tells apart none offered', async () => {
    const offer = signRelayOffer(
      {
        endpointId: 'ab'.repeat(32),
        url: 'https://127.0.0.1:7443',
        certPin: `${'E'.repeat(43)}=`,
        issuedAt: '2026-12-28T00:00:00Z',
        expiresAt: '2026-12-28T06:00:00Z',
      },
      patient.secretKey,
    );
    const common = { view: null, authors: true, admit: admitAny };
    const [mine, theirs] = await pair().sync({
      a: { ...common, identity: patient, store: createMemoryStore(), relayOffer: offer },
      b: { ...common, identity: daughter, store: createMemoryStore() },
    });
    expect(theirs.peerRelayOffer).toEqual(offer);
    expect(mine.peerRelayOffer).toBeNull();
  });

  it('streams a thousand entries both ways and ends complete', async () => {
    const hers = makeEntries({ deviceId: patient.deviceId, count: 1000 });
    const his = makeEntries({ deviceId: daughter.deviceId, count: 40, seed: 9 });
    const patientStore = createMemoryStore(hers);
    const daughterStore = createMemoryStore(his);

    const [fromPatient, fromDaughter] = await pair().sync({
      a: { identity: patient, store: patientStore, view: FULL_VIEW, authors: true, admit: admitAny },
      b: { identity: daughter, store: daughterStore, view: FULL_VIEW, authors: true, admit: admitAny },
    });

    expect(fromPatient.status).toBe('complete');
    expect(fromDaughter.status).toBe('complete');
    expect(fromPatient.sent.rows).toBe(1000);
    expect(fromDaughter.sent.rows).toBe(40);
    expect(daughterStore.rows.size).toBe(1040);
    expect(patientStore.rows.size).toBe(1040);
    // Handshake and first byte, which is the app's half of "pairing to first byte".
    expect(fromPatient.timings.handshakeMs).toBeGreaterThanOrEqual(0);
    expect(fromPatient.timings.firstMessageMs).not.toBeNull();
  });

  it('is idempotent: syncing twice inserts nothing the second time', async () => {
    const hers = makeEntries({ deviceId: patient.deviceId, count: 120 });
    const patientStore = createMemoryStore(hers);
    const daughterStore = createMemoryStore();

    const once = {
      a: { identity: patient, store: patientStore, view: FULL_VIEW, authors: true, admit: admitAny },
      b: { identity: daughter, store: daughterStore, view: FULL_VIEW, authors: true, admit: admitAny },
    };
    await pair().sync(once);
    const [, second] = await pair().sync(once);

    expect(daughterStore.rows.size).toBe(120);
    expect(second.received.inserted).toBe(0);
    // Nothing is even offered the second time: the cursor says the log is already there.
    expect(second.received.rows).toBe(0);
  });

  it('authenticates the peer: a handshake signed by someone else is refused', async () => {
    const impostor = identityOf(3, 'device-impostor');
    const network = createLoopbackNetwork();
    const left = network.join(patient.publicKey);
    // The impostor answers on the key the transport presents as the daughter's.
    const right = network.join(daughter.publicKey);

    const incoming = right.accept()[Symbol.asyncIterator]();
    const dialled = await left.connect(daughter.publicKey);
    const answered = (await incoming.next()).value as PeerStream;

    const attempt = Promise.all([
      runSession(dialled, {
        identity: patient,
        store: createMemoryStore(),
        view: FULL_VIEW,
        isInitiator: true,
        authors: true, admit: admitAny,
      }),
      runSession(answered, {
        identity: impostor,
        store: createMemoryStore(),
        view: FULL_VIEW,
        isInitiator: false,
        authors: true, admit: admitAny,
      }),
    ]);

    await expect(attempt).rejects.toThrow(/identity the transport did not present/);
  });
});

describe('when the connection drops', () => {
  it('keeps what arrived and resumes from it', async () => {
    const hers = makeEntries({ deviceId: patient.deviceId, count: 1000 });
    const patientStore = createMemoryStore(hers);
    const daughterStore = createMemoryStore();

    // Cut the link part-way through the stream, at a byte count that lands inside a batch.
    const cut = pair();
    cut.network.cutAfter(60_000);
    const [interrupted] = await cut.sync({
      a: { identity: patient, store: patientStore, view: FULL_VIEW, authors: true, admit: admitAny },
      b: { identity: daughter, store: daughterStore, view: FULL_VIEW, authors: true, admit: admitAny },
    });

    expect(interrupted.status).toBe('interrupted');
    const landed = daughterStore.rows.size;
    expect(landed).toBeGreaterThan(0);
    expect(landed).toBeLessThan(1000);

    // Relaunch: nothing was carried over from the dead session but the rows themselves.
    const [resumed] = await pair().sync({
      a: { identity: patient, store: patientStore, view: FULL_VIEW, authors: true, admit: admitAny },
      b: { identity: daughter, store: daughterStore, view: FULL_VIEW, authors: true, admit: admitAny },
    });

    expect(resumed.status).toBe('complete');
    expect(daughterStore.rows.size).toBe(1000);
    // The resume sent only what was missing — the log was its own cursor.
    expect(resumed.sent.rows).toBe(1000 - landed);
  });

  it('delivers what was written while a phone was in airplane mode', async () => {
    const patientStore = createMemoryStore(makeEntries({ deviceId: patient.deviceId, count: 50 }));
    const daughterStore = createMemoryStore();

    await pair().sync({
      a: { identity: patient, store: patientStore, view: FULL_VIEW, authors: true, admit: admitAny },
      b: { identity: daughter, store: daughterStore, view: FULL_VIEW, authors: true, admit: admitAny },
    });
    expect(daughterStore.rows.size).toBe(50);

    // Ten minutes of no signal, and the patient keeps logging.
    const offline = createLoopbackNetwork();
    offline.join(patient.publicKey);
    offline.join(daughter.publicKey);
    offline.setOffline(daughter.publicKey, true);
    await expect(
      offline.join(patient.publicKey).connect(daughter.publicKey),
    ).rejects.toThrow(/not reachable/);

    for (const row of makeEntries({ deviceId: patient.deviceId, count: 10, seed: 3, startedAt: Date.UTC(2026, 6, 1) })) {
      patientStore.rows.set(row.id, row);
    }

    const [, back] = await pair().sync({
      a: { identity: patient, store: patientStore, view: FULL_VIEW, authors: true, admit: admitAny },
      b: { identity: daughter, store: daughterStore, view: FULL_VIEW, authors: true, admit: admitAny },
    });

    expect(back.received.inserted).toBe(10);
    expect(daughterStore.rows.size).toBe(60);
  });
});

describe('where each log is sent from (B6-02)', () => {
  // The daughter holds the patient's last row alone, as a narrower view would have left her: her
  // cursor is past nine rows she never had.
  const setUp = () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 10 }).sort((a, b) =>
      a.id < b.id ? -1 : 1,
    );
    return { rows, patientStore: createMemoryStore(rows), daughterStore: createMemoryStore([rows[9]!]) };
  };

  it('starts from the peer’s cursor alone when the sender names nothing', async () => {
    const { patientStore, daughterStore } = setUp();
    const [sent] = await pair().sync({
      a: { identity: patient, store: patientStore, view: FULL_VIEW, authors: true, admit: admitAny },
      b: { identity: daughter, store: daughterStore, view: FULL_VIEW, authors: true, admit: admitAny },
    });
    expect(sent.sent.rows).toBe(0);
    expect(daughterStore.rows.size).toBe(1);
  });

  it('starts from the lower of the two, so a log its own record starts over goes again whole', async () => {
    const { patientStore, daughterStore } = setUp();
    const [sent] = await pair().sync({
      a: {
        identity: patient,
        store: patientStore,
        view: FULL_VIEW,
        authors: true, admit: admitAny,
        sendFrom: new Map([[patient.deviceId, null]]),
      },
      b: { identity: daughter, store: daughterStore, view: FULL_VIEW, authors: true, admit: admitAny },
    });
    expect(sent.sent.rows).toBe(10);
    expect(daughterStore.rows.size).toBe(10);

    const fresh = setUp();
    const [part] = await pair().sync({
      a: {
        identity: patient,
        store: fresh.patientStore,
        view: FULL_VIEW,
        authors: true, admit: admitAny,
        sendFrom: new Map([[patient.deviceId, fresh.rows[4]!.id]]),
      },
      b: { identity: daughter, store: fresh.daughterStore, view: FULL_VIEW, authors: true, admit: admitAny },
    });
    expect(part.sent.rows).toBe(5);
    expect([...fresh.daughterStore.rows.keys()].sort()).toEqual(fresh.rows.slice(5).map((row) => row.id));
  });
});

describe('what a peer is told', () => {
  it('sends a band, and the reading is nowhere on the wire', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 30 });
    const patientStore = createMemoryStore(rows);
    const daughterStore = createMemoryStore();
    const wire: Uint8Array[] = [];

    await pair().sync({
      a: {
        identity: patient,
        store: patientStore,
        // Her doctor's band, transcribed by her, not invented here.
        view: glucoseBandView({ lowMgdl: 80, highMgdl: 180 }),
        authors: true, admit: admitAny,
      },
      b: { identity: daughter, store: daughterStore, view: FULL_VIEW, authors: true, admit: admitAny },
      tap: (bytes) => wire.push(bytes),
    });

    const received = [...daughterStore.rows.values()];
    expect(received).toHaveLength(30);
    expect(received.every((row) => row.kind === 'view:glucose_band')).toBe(true);
    expect(received.every((row) => row.glucoseMgdl === null)).toBe(true);

    // The point of projecting before sealing: the payload is not on the wire either.
    //
    // Asserted on structural markers rather than on the values. A three-digit number turns up in
    // ten kilobytes of sealed bytes often enough to fail this test roughly one run in four — a
    // flaky assertion in a suite about confidentiality is worse than none, because it teaches
    // whoever sees it red to run it again. `valueMgdl` is nine characters and will not appear by
    // chance in this universe; the rows the daughter actually received are checked above, which
    // is the property that matters.
    const sent = fromUtf8(concatBytes(wire));
    expect(sent).not.toContain('valueMgdl');
    expect(sent).not.toContain('"glucose"');
    expect(sent).not.toContain('"kind":"glucose"');
  });

  it('carries a tombstone to a band peer, so a deleted reading does not linger', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 3 });
    const tombstone: SyncEntry = {
      ...rows[0]!,
      id: rows[2]!.id.slice(0, 24) + 'ZZ',
      kind: 'tombstone',
      targetId: rows[0]!.id,
      glucoseMgdl: null,
      payload: '{}',
    };
    const patientStore = createMemoryStore([...rows, tombstone]);
    const daughterStore = createMemoryStore();

    await pair().sync({
      a: { identity: patient, store: patientStore, view: glucoseBandView({ lowMgdl: 80, highMgdl: 180 }), authors: true, admit: admitAny },
      b: { identity: daughter, store: daughterStore, view: FULL_VIEW, authors: true, admit: admitAny },
    });

    expect([...daughterStore.rows.values()].some((row) => row.kind === 'tombstone')).toBe(true);
  });
});

describe('a row that is not a row', () => {
  it('costs one row, not the session', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 5 });
    const patientStore = createMemoryStore(rows);
    const daughterStore = createMemoryStore();

    // A peer running a newer build sends a kind this one has never heard of. It should cost
    // that reading and nothing else — the alternative is a family member whose phone stops
    // syncing entirely the week after the patient updates.
    const fromTheFuture = { ...rows[2]!, id: rows[2]!.id, kind: 'hydration' } as unknown as SyncEntry;
    patientStore.rows.set(fromTheFuture.id, fromTheFuture);

    const [, received] = await pair().sync({
      a: { identity: patient, store: patientStore, view: FULL_VIEW, authors: true, admit: admitAny },
      b: { identity: daughter, store: daughterStore, view: FULL_VIEW, authors: true, admit: admitAny },
    });

    expect(received.status).toBe('complete');
    expect(received.received.rejected).toBe(1);
    expect(daughterStore.rows.size).toBe(4);
  });
});

describe('attachments', () => {
  it('transfers them, verifies the digest, and does not send them twice', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 40 });
    // Four small ones here; the on-device harness streams the ADR's twenty at ~30 MB.
    const files = makeAttachments(rows, { count: 4, bytesEach: 200_000 });
    const patientStore = createMemoryStore(rows);
    for (const file of files) {
      patientStore.blobs.set(file.meta.sha256, file.bytes);
      patientStore.meta.set(file.meta.id, file.meta);
    }
    const daughterStore = createMemoryStore();

    const [sentResult, receivedResult] = await pair().sync({
      a: { identity: patient, store: patientStore, view: FULL_VIEW, authors: true, admit: admitAny },
      b: { identity: daughter, store: daughterStore, view: FULL_VIEW, authors: true, admit: admitAny },
    });

    expect(sentResult.sent.attachments).toBe(4);
    expect(receivedResult.received.attachments).toBe(4);
    for (const file of files) {
      expect(daughterStore.blobs.get(file.meta.sha256)).toStrictEqual(file.bytes);
    }

    const [again] = await pair().sync({
      a: { identity: patient, store: patientStore, view: FULL_VIEW, authors: true, admit: admitAny },
      b: { identity: daughter, store: daughterStore, view: FULL_VIEW, authors: true, admit: admitAny },
    });
    expect(again.sent.attachments).toBe(0);
  });

  it('asks the view row by row when it has an answer, and per view when it has none (2026-10-30)', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 6 });
    const files = makeAttachments(rows, { count: 2, bytesEach: 8_000 });
    const patientStore = createMemoryStore(rows);
    for (const file of files) await patientStore.putAttachment(file.meta, chunksOf(file.bytes));
    const [first, second] = files;
    const onlyFirst = (row: SyncEntry) => row.id === first!.meta.entryId;

    // A view that carries none by itself, and says yes for one row: that row's file goes.
    const narrow = createMemoryStore();
    const [sent] = await pair().sync({
      a: {
        identity: patient,
        store: patientStore,
        view: { ...FULL_VIEW, attachments: false, rowAttachments: (row) => (onlyFirst(row) ? true : undefined) },
        authors: true, admit: admitAny,
      },
      b: { identity: daughter, store: narrow, view: FULL_VIEW, authors: true, admit: admitAny },
    });
    expect(sent.sent.attachments).toBe(1);
    expect(narrow.blobs.has(first!.meta.sha256)).toBe(true);
    expect(narrow.blobs.has(second!.meta.sha256)).toBe(false);

    // A view that carries them, and says no for one row: every file but that row's goes.
    const wide = createMemoryStore();
    await pair().sync({
      a: {
        identity: patient,
        store: patientStore,
        view: { ...FULL_VIEW, rowAttachments: (row) => (onlyFirst(row) ? false : undefined) },
        authors: true, admit: admitAny,
      },
      b: { identity: daughter, store: wide, view: FULL_VIEW, authors: true, admit: admitAny },
    });
    expect(wide.blobs.has(first!.meta.sha256)).toBe(false);
    expect(wide.blobs.has(second!.meta.sha256)).toBe(true);
  });

  it('refuses bytes that do not hash to the name they arrived under', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 2 });
    const [file] = makeAttachments(rows, { count: 1, bytesEach: 4096 });
    const store = createMemoryStore(rows);
    expect(await store.putAttachment(file!.meta, chunksOf(randomBytes(4096)))).toBe(false);
    expect(await store.hasAttachment(file!.meta.sha256)).toBe(false);
  });
});

/**
 * Added 2026-09-23 with the direct transport (ADR-15 §9 step 3). The session is unchanged in
 * shape; these are the three things a live session now tells or offers that a mailbox deposit
 * already did or could not.
 */
describe('what a session carries beyond the rows', () => {
  it("names the sender's view on its batches, and declares it once when it has no rows", async () => {
    const daughterStore = createMemoryStore();
    const [, fromDaughter] = await pair().sync({
      a: {
        identity: patient,
        store: createMemoryStore(),
        view: glucoseBandView({ lowMgdl: 80, highMgdl: 130 }),
        authors: true, admit: admitAny,
      },
      b: { identity: daughter, store: daughterStore, view: FULL_VIEW, authors: true, admit: admitAny },
    });
    // Nothing to send, and the daughter's phone still learns what window it has (ADR-18 §6).
    expect(fromDaughter.peerView).toBe(glucoseBandView({ lowMgdl: 80, highMgdl: 130 }).name);
    expect(daughterStore.rows.size).toBe(0);
  });

  // PLAN M48-2: the account's install rows go beside its batches, as a deposit's do, and the
  // receiver has them before it admits the rows they came with.
  it('carries what the account puts beside its batches, taken before the rows they came with', async () => {
    const statement = { roster: 'one install row' };
    const order: string[] = [];
    await pair().sync({
      a: {
        identity: patient,
        store: createMemoryStore(makeEntries({ deviceId: patient.deviceId, count: 3 })),
        view: FULL_VIEW,
        authors: true, admit: admitAny,
        besideEntries: [statement],
      },
      b: {
        identity: daughter,
        store: createMemoryStore(),
        view: FULL_VIEW,
        authors: true,
        takeEntries: async (entries) => {
          expect(entries).toContainEqual(statement);
          order.push('entries');
        },
        admit: () => {
          order.push('row');
          return true;
        },
      },
    });
    expect(order[0]).toBe('entries');
    expect(order.filter((step) => step === 'row')).toHaveLength(3);
  });

  it('declares nothing for a store it does not author in', async () => {
    const network = createLoopbackNetwork();
    const left = network.join(patient.publicKey);
    const right = network.join(daughter.publicKey);
    const incoming = right.accept()[Symbol.asyncIterator]();
    const dialled = await left.connect(daughter.publicKey);
    const answered = (await incoming.next()).value as PeerStream;

    const [, fromDaughter] = await Promise.all([
      runSession(dialled, {
        identity: patient,
        store: createMemoryStore(makeEntries({ deviceId: patient.deviceId, count: 5 })),
        view: FULL_VIEW,
        authors: false, admit: admitAny,
        isInitiator: true,
      }),
      runSession(answered, {
        identity: daughter,
        store: createMemoryStore(),
        view: FULL_VIEW,
        authors: true, admit: admitAny,
        isInitiator: false,
      }),
    ]);
    expect(fromDaughter.peerView).toBeNull();
    expect(fromDaughter.received.rows).toBe(0);
  });

  it('reports what the peer held when it began, which a sender may move its own cursor up to', async () => {
    const hers = makeEntries({ deviceId: patient.deviceId, count: 30 });
    const [fromPatient] = await pair().sync({
      a: { identity: patient, store: createMemoryStore(hers), view: FULL_VIEW, authors: true, admit: admitAny },
      b: { identity: daughter, store: createMemoryStore(hers.slice(0, 12)), view: FULL_VIEW, authors: true, admit: admitAny },
    });
    expect(fromPatient.peerHave).toStrictEqual([{ deviceId: patient.deviceId, lastUlid: hers[11]!.id }]);
    expect(fromPatient.sent.rows).toBe(18);
  });

  it('sends photographs of rows the peer already holds when they are offered, once', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 8 });
    const files = makeAttachments(rows, { count: 2, bytesEach: 50_000 });
    const patientStore = createMemoryStore(rows);
    for (const file of files) await patientStore.putAttachment(file.meta, chunksOf(file.bytes));
    // The rows arrived earlier by mailbox, which carries no bytes (ADR-15 §9).
    const daughterStore = createMemoryStore(rows);
    const offered = files.map((file) => file.meta);

    const [first, received] = await pair().sync({
      a: { identity: patient, store: patientStore, view: FULL_VIEW, authors: true, admit: admitAny, offerAttachments: offered },
      b: { identity: daughter, store: daughterStore, view: FULL_VIEW, authors: true, admit: admitAny },
    });
    expect(first.sent.rows).toBe(0);
    expect(first.sent.attachments).toBe(2);
    expect(received.received.attachments).toBe(2);

    // Offered again: the daughter says what she holds, and nothing is sent twice.
    const [second] = await pair().sync({
      a: { identity: patient, store: patientStore, view: FULL_VIEW, authors: true, admit: admitAny, offerAttachments: offered },
      b: {
        identity: daughter,
        store: daughterStore,
        view: FULL_VIEW,
        authors: true, admit: admitAny,
        heldAttachments: [...daughterStore.blobs.keys()],
      },
    });
    expect(second.sent.attachments).toBe(0);
  });

  it('sends the files of rows this side signed itself even when it authors nothing (PLAN M27-4)', async () => {
    // A clinic: it holds the patient's record and authors none of it, so `authors` is false and
    // its view sends nothing, and the clip of an education row it signed still reaches the phone.
    const rows = makeEntries({ deviceId: patient.deviceId, count: 2 });
    const [file] = makeAttachments(rows, { count: 1, bytesEach: 40_000 });
    const clinicStore = createMemoryStore(rows);
    await clinicStore.putAttachment(file!.meta, chunksOf(file!.bytes));
    const phoneStore = createMemoryStore(rows);
    const nothing = { name: 'none', attachments: false, project: () => null };
    const [fromClinic, atPhone] = await pair().sync({
      a: { identity: patient, store: clinicStore, view: nothing, authors: false, admit: admitAny, ownAttachments: [file!.meta], offerAttachments: [file!.meta] },
      b: { identity: daughter, store: phoneStore, view: FULL_VIEW, authors: true, admit: admitAny },
    });
    expect(fromClinic.sent.rows).toBe(0);
    expect(fromClinic.sent.attachments).toBe(1);
    expect(atPhone.received.attachments).toBe(1);
    expect(phoneStore.blobs.has(file!.meta.sha256)).toBe(true);
    // Without it, a side that authors nothing sends no file, whatever it offers.
    const [quiet] = await pair().sync({
      a: { identity: patient, store: clinicStore, view: nothing, authors: false, admit: admitAny, offerAttachments: [file!.meta] },
      b: { identity: daughter, store: createMemoryStore(rows), view: FULL_VIEW, authors: true, admit: admitAny },
    });
    expect(quiet.sent.attachments).toBe(0);
  });

  it('lands only what the receiver admits, so a revocation it refuses removes nothing', async () => {
    // A modified build on a paired phone names the *receiver's* device as the revoker's own.
    // On an account that authors, the rows under that id are that person's record (ADR-17 §3).
    const theirs = makeEntries({ deviceId: daughter.deviceId, count: 6 });
    const hostile = createRevocation(patient, {
      mode: 'stop_and_remove',
      peer: bytesToHex(daughter.publicKey),
      scope: { deviceIds: [daughter.deviceId] },
    });
    const run = async (admit?: (row: SyncEntry) => boolean) => {
      const victim = createMemoryStore(theirs);
      const [, result] = await pair().sync({
        a: { identity: patient, store: createMemoryStore([hostile]), view: FULL_VIEW, authors: true, admit: admitAny },
        b: { identity: daughter, store: victim, view: FULL_VIEW, authors: true, admit: admitAny, ...(admit ? { admit } : {}) },
      });
      return { received: result.received, victim };
    };

    // Without the rule, the package's own bound still holds since 2026-10-16: a revocation never
    // takes the rows of the device honouring it, whatever ids its scope names.
    const open = await run();
    expect(open.received.revoked).toBe(0);
    expect(open.victim.rows.size).toBe(7);

    const guarded = await run((row) => row.kind !== 'revoke');
    expect(guarded.received.revoked).toBe(0);
    expect(guarded.received.rejected).toBe(1);
    expect(guarded.victim.rows.size).toBe(6);
  });

  it('never offers photographs through a view that carries none', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 4 });
    const [file] = makeAttachments(rows, { count: 1, bytesEach: 10_000 });
    const patientStore = createMemoryStore(rows);
    await patientStore.putAttachment(file!.meta, chunksOf(file!.bytes));

    const [sent] = await pair().sync({
      a: {
        identity: patient,
        store: patientStore,
        view: glucoseBandView({ lowMgdl: 80, highMgdl: 130 }),
        authors: true, admit: admitAny,
        offerAttachments: [file!.meta],
      },
      b: { identity: daughter, store: createMemoryStore(), view: FULL_VIEW, authors: true, admit: admitAny },
    });
    expect(sent.sent.attachments).toBe(0);
  });
});

describe('the message a session no longer has', () => {
  it('has no ack, because the receiver computes its own cursor', () => {
    // The catalogue's two (ADR-21 §7, 2026-10-25) are new things to say, not a restatement, and
    // so is the rendition (2026-10-30, PLAN M26-4), which only a mailbox frame carries.
    expect(Object.keys(MESSAGE_TYPE)).toStrictEqual([
      'cursors',
      'batch',
      'attachment',
      'chunk',
      'done',
      'statements',
      'module',
      'rendition',
    ]);
  });
});

/**
 * Sitting 4 (2026-10-08): a peer that accepted a connection and then said nothing held the
 * phone's session, and its whole sync run, for close to an hour, because a live but silent QUIC
 * connection never errors. The session now ends after `idleMs` of silence either way.
 */
describe('a peer that goes quiet', () => {
  it('ends the session when the peer accepts and never speaks', async () => {
    const network = createLoopbackNetwork();
    const left = network.join(patient.publicKey);
    const right = network.join(daughter.publicKey);
    const incoming = right.accept()[Symbol.asyncIterator]();
    const dialled = await left.connect(daughter.publicKey);
    await incoming.next(); // accepted, and then nothing: no session runs on that side

    const started = Date.now();
    await expect(
      runSession(dialled, {
        identity: patient,
        store: createMemoryStore(),
        view: FULL_VIEW,
        authors: true, admit: admitAny,
        isInitiator: true,
        idleMs: 50,
      }),
    ).rejects.toThrow('the peer went quiet');
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('calls a session interrupted when the peer goes quiet after the handshake', async () => {
    const network = createLoopbackNetwork();
    const left = network.join(patient.publicKey);
    const right = network.join(daughter.publicKey);
    const incoming = right.accept()[Symbol.asyncIterator]();
    const dialled = await left.connect(daughter.publicKey);
    const answered = (await incoming.next()).value as PeerStream;

    // The daughter's side sends its handshake and then nothing more reaches the patient.
    let sends = 0;
    const muted: PeerStream = {
      ...answered,
      send: async (bytes) => {
        sends += 1;
        if (sends === 1) await answered.send(bytes);
      },
      finish: async () => {},
    };

    const [mine] = await Promise.all([
      runSession(dialled, {
        identity: patient,
        store: createMemoryStore(),
        view: FULL_VIEW,
        authors: true, admit: admitAny,
        isInitiator: true,
        idleMs: 50,
      }),
      runSession(muted, {
        identity: daughter,
        store: createMemoryStore(),
        view: FULL_VIEW,
        authors: true, admit: admitAny,
        isInitiator: false,
        idleMs: 50,
      }).catch(() => null),
    ]);
    expect(mine.status).toBe('interrupted');
  });
});

describe('the review of PR #121 (2026-10-16)', () => {
  it('fills a batch by UTF-8 bytes, so Nepali notes go in batches that encode', async () => {
    const at = Date.UTC(2026, 6, 1, 8);
    const text = 'मधुमेह'.repeat(330);
    const notes: SyncEntry[] = Array.from({ length: 30 }, (_, index) => ({
      id: ulid(at + index * 60_000),
      kind: 'note',
      occurredAt: new Date(at + index * 60_000).toISOString(),
      recordedAt: new Date(at + index * 60_000).toISOString(),
      deviceId: patient.deviceId,
      source: 'manual',
      supersedesId: null,
      targetId: null,
      payload: JSON.stringify({ text }),
      glucoseMgdl: null,
      aiModelId: null,
      aiSuggestion: null,
    }));
    const daughterStore = createMemoryStore();
    const [sent, received] = await pair().sync({
      a: { identity: patient, store: createMemoryStore(notes), view: FULL_VIEW, authors: true, admit: admitAny },
      b: { identity: daughter, store: daughterStore, view: FULL_VIEW, authors: true, admit: admitAny },
    });
    expect(sent.status).toBe('complete');
    expect(received.status).toBe('complete');
    expect(daughterStore.rows.size).toBe(30);
  });

  it('delivers every attachment that shares a file, and sends the bytes once', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 3 });
    const bytes = new Uint8Array(5000).fill(3);
    const digest = bytesToHex(sha256(bytes));
    const metas = rows.map((row, index) => ({
      id: ulid(Date.UTC(2026, 6, 1) + index),
      entryId: row.id,
      mime: 'application/pdf',
      sha256: digest,
      byteSize: bytes.length,
      createdAt: row.recordedAt,
    }));
    const meta = (index: number) => metas[index]!;
    const patientStore = createMemoryStore(rows);
    await patientStore.putAttachment(meta(0), chunksOf(bytes));
    await patientStore.putAttachment(meta(1), chunksOf(bytes));
    const daughterStore = createMemoryStore();

    const [first, got] = await pair().sync({
      a: { identity: patient, store: patientStore, view: FULL_VIEW, authors: true, admit: admitAny },
      b: { identity: daughter, store: daughterStore, view: FULL_VIEW, authors: true, admit: admitAny },
    });
    expect(first.sent.attachments).toBe(1);
    expect(got.received.attachments).toBe(2);
    expect([...daughterStore.meta.keys()].sort()).toEqual([meta(0).id, meta(1).id].sort());

    // The same file on a third entry, to a peer that says it holds the bytes: metadata only.
    await patientStore.putAttachment(meta(2), chunksOf(bytes));
    const [second, again] = await pair().sync({
      a: { identity: patient, store: patientStore, view: FULL_VIEW, authors: true, admit: admitAny, offerAttachments: [meta(2)] },
      b: { identity: daughter, store: daughterStore, view: FULL_VIEW, authors: true, admit: admitAny, heldAttachments: [digest] },
    });
    expect(second.sent.attachments).toBe(0);
    expect(again.received.attachments).toBe(1);
    expect(daughterStore.meta.has(meta(2).id)).toBe(true);
    expect(daughterStore.blobs.size).toBe(1);
  });

  it('takes an attachment it already holds as a no-op, and keeps its copy', async () => {
    const store = createMemoryStore();
    const bytes = new Uint8Array(100).fill(9);
    const item = {
      id: ulid(Date.UTC(2026, 6, 1)),
      entryId: ulid(Date.UTC(2026, 6, 1) - 1),
      mime: 'image/jpeg',
      sha256: bytesToHex(sha256(bytes)),
      byteSize: bytes.length,
      createdAt: '2026-07-01T00:00:00.000Z',
    };
    expect(await store.putAttachment(item, chunksOf(bytes))).toBe(true);
    expect(await store.putAttachment(item, chunksOf(bytes))).toBe(true);
    expect(store.blobs.get(item.sha256)).toEqual(bytes);
  });
});

describe('rows this side owes the peer (ADR-35 §7; PLAN M51-8)', () => {
  it('go to the peer from a side that authors nothing, with no view name, and land once', async () => {
    const network = createLoopbackNetwork();
    const left = network.join(patient.publicKey);
    const right = network.join(daughter.publicKey);
    const owed = makeEntries({ deviceId: daughter.deviceId, count: 3 });
    const already = owed[0]!;
    const phone = createMemoryStore([already]);
    const desk = createMemoryStore(makeEntries({ deviceId: patient.deviceId, count: 2 }));
    const incoming = right.accept()[Symbol.asyncIterator]();
    const dialled = await left.connect(daughter.publicKey);
    const answered = (await incoming.next()).value as PeerStream;
    const [atPhone, atDesk] = await Promise.all([
      runSession(dialled, { identity: patient, store: phone, view: FULL_VIEW, authors: false, isInitiator: true, admit: () => true }),
      runSession(answered, { identity: daughter, store: desk, view: { name: 'none', attachments: false, project: () => null }, authors: false, admit: admitAny, isInitiator: false, owedRows: owed, owedEntries: [{ listing: 'beside' }] }),
    ]);
    expect(atDesk.status).toBe('complete');
    expect(atDesk.sent.rows).toBe(3);
    // One was already on the phone, by the mailbox: kept once.
    expect(atPhone.received).toMatchObject({ rows: 3, inserted: 2, skipped: 1 });
    expect([...phone.rows.keys()].sort()).toEqual(owed.map((row) => row.id).sort());
    // The desk's own record of the phone's log stayed where it was: nothing else crossed.
    expect(desk.rows.size).toBe(2);
    expect(atPhone.peerView).toBeNull();
  });
});

describe('what one message cannot hold', () => {
  const rowsOf = (count: number, bytes: number) =>
    makeEntries({ deviceId: patient.deviceId, count }).map((row) => ({
      ...row,
      payload: JSON.stringify({ note: 'x'.repeat(bytes) }),
    }));
  const run = async (
    rows: SyncEntry[],
    a: Partial<SessionOptions> = {},
    b: Partial<SessionOptions> = {},
  ) => {
    const to = createMemoryStore();
    const [sent, got] = await pair().sync({
      a: { identity: patient, store: createMemoryStore(rows), view: FULL_VIEW, admit: admitAny, authors: true, ...a },
      b: { identity: daughter, store: to, view: null, admit: admitAny, authors: false, ...b },
    });
    return { sent, got, to };
  };

  it('passes over a row larger than a message, names it, and sends the rest', async () => {
    const rows = rowsOf(5, 100);
    rows[2] = { ...rows[2]!, payload: JSON.stringify({ note: 'x'.repeat(70_000) }) };
    const { sent, got, to } = await run(rows);
    expect([sent.status, got.status]).toEqual(['complete', 'complete']);
    expect(sent.tooLarge).toEqual([rows[2]!.id]);
    expect([...to.rows.keys()].sort()).toEqual(rows.filter((_, n) => n !== 2).map((row) => row.id).sort());
    expect(sent.sent.rows).toBe(4);
  });

  it('counts what travels beside the rows, and splits or leaves it off to fit', async () => {
    const beside = Array.from({ length: 16 }, (_, n) => ({ n, text: 'y'.repeat(3_000) }));
    const { sent, to } = await run(rowsOf(30, 3_000), { besideEntries: beside });
    expect(sent.status).toBe('complete');
    expect(to.rows.size).toBe(30);
    // What the rows need is never left off: the batch is halved until both fit.
    const seen: number[] = [];
    const owed = await run([], { owedRows: rowsOf(12, 4_000), owedEntries: beside.slice(0, 8) }, {
      admit: (_row, entries) => seen.push(entries.length) > 0,
    });
    expect(owed.sent.status).toBe('complete');
    expect(owed.to.rows.size).toBe(12);
    expect(new Set(seen)).toEqual(new Set([8]));
  });

  it('says what it holds as far as a message goes, with a thousand files or logs behind it', async () => {
    const digests = Array.from({ length: 1_024 }, (_, n) => bytesToHex(sha256(Uint8Array.of(n & 255, n >> 8))));
    const files = await run(rowsOf(3, 10), {}, { heldAttachments: digests });
    expect([files.sent.status, files.to.rows.size]).toEqual(['complete', 3]);

    const logs = Array.from({ length: 700 }, (_, n) =>
      makeEntries({ deviceId: `device-${String(n).padStart(4, '0')}-${'z'.repeat(40)}`, count: 1 })[0]!,
    );
    const [, got] = await pair().sync({
      a: { identity: patient, store: createMemoryStore(rowsOf(3, 10)), view: FULL_VIEW, admit: admitAny, authors: true },
      b: { identity: daughter, store: createMemoryStore(logs), view: null, admit: admitAny, authors: false },
    });
    expect([got.status, got.received.inserted]).toEqual(['complete', 3]);
  });
});

describe('an empty file', () => {
  it('is kept in the session it arrives in, and the file after it too', async () => {
    const [row] = makeEntries({ deviceId: patient.deviceId, count: 1 });
    const from = createMemoryStore([row!]);
    const to = createMemoryStore();
    for (const [n, bytes] of [new Uint8Array(0), Uint8Array.of(1, 2, 3)].entries())
      await from.putAttachment(
        {
          id: `file-${n}`,
          entryId: row!.id,
          mime: 'image/png',
          sha256: bytesToHex(sha256(bytes)),
          byteSize: bytes.length,
          createdAt: row!.recordedAt,
        },
        chunksOf(bytes),
      );
    const [, got] = await pair().sync({
      a: { identity: patient, store: from, view: FULL_VIEW, admit: admitAny, authors: true },
      b: { identity: daughter, store: to, view: null, admit: admitAny, authors: false },
    });
    expect(got.status).toBe('complete');
    expect(got.received.attachments).toBe(2);
    expect([...to.meta.keys()].sort()).toEqual(['file-0', 'file-1']);
  });
});

describe('a farewell that reaches her own second device', () => {
  const other = bytesToHex(new Uint8Array(32).fill(5));
  const farewell = (peer: string) => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 5 });
    const revoke = createRevocation(patient, {
      peer,
      mode: 'stop_and_remove',
      scope: { deviceIds: [patient.deviceId] },
    });
    return { rows, revoke };
  };
  const deliver = async (
    options: Pick<SessionOptions, 'authors' | 'honourRevocations'>,
    peer = other,
  ) => {
    const { rows, revoke } = farewell(peer);
    const network = createLoopbackNetwork();
    const left = network.join(patient.publicKey);
    const incoming = network.join(daughter.publicKey).accept()[Symbol.asyncIterator]();
    const dialled = await left.connect(daughter.publicKey);
    const answered = (await incoming.next()).value as PeerStream;
    const store = createMemoryStore(rows);
    await Promise.all([
      runSession(dialled, { identity: patient, store: createMemoryStore([...rows, revoke]), view: FULL_VIEW, admit: admitAny, authors: true, isInitiator: true }),
      runSession(answered, { identity: daughter, store, view: FULL_VIEW, admit: admitAny, isInitiator: false, ...options }),
    ]);
    return [...store.rows.values()].filter((row) => row.kind !== 'revoke').length;
  };

  it('removes nothing from an account that authors when it names someone else, and what it names from one held for her', async () => {
    expect(await deliver({ authors: true })).toBe(5);
    expect(await deliver({ authors: false })).toBe(0);
    // Addressed to this very device, it is honoured whatever else the device writes.
    expect(await deliver({ authors: true }, bytesToHex(daughter.publicKey))).toBe(0);
    // A held account that also sends posts of its own.
    expect(await deliver({ authors: true, honourRevocations: true })).toBe(0);
  });
});
