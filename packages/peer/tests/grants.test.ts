import { describe, expect, it } from 'vitest';

import { makeEntries } from './fixtures.ts';
import {
  bytesToHex,
  FULL_VIEW,
  PAY_KIND_SPECS,
  PAY_MODALITY,
  registerKinds,
  registeredViews,
  relayOf,
  sha256,
  ulid,
} from '../src/deps.ts';
import {
  createGrant,
  grantView,
  resolveGrant,
  resolveGrantState,
  viewForState,
  type GrantPayload,
} from '../src/grants.ts';
import { identityFromSeed } from '../src/identity.ts';
import { createLoopbackNetwork } from '../src/loopback.ts';
import { MESSAGE_TYPE, type Message, type SyncEntry } from '../src/messages.ts';
import { applyRevocation, createRevocation } from '../src/revocation.ts';
import { admitAny, runSession } from '../src/session.ts';
import { chunksOf, createMemoryStore } from '../src/store.ts';
import { encodeMessage } from '../src/wire.ts';
import type { PeerStream } from '../src/transport.ts';

/**
 * The share act, and how a share ends (ADR-16 §1, §3).
 *
 * The case worth the most attention is the last one: a peer whose share has ended is still told
 * that it ended. A caretaker who simply stopped receiving readings would be left wondering
 * whether the patient had stopped taking them.
 */

const patient = identityFromSeed('device-patient', new Uint8Array(32).fill(1));
const daughter = identityFromSeed('device-daughter', new Uint8Array(32).fill(2));
const peerHex = bytesToHex(daughter.publicKey);

async function sync(
  mine: ReturnType<typeof createMemoryStore>,
  theirs: ReturnType<typeof createMemoryStore>,
  view = FULL_VIEW,
) {
  const network = createLoopbackNetwork();
  const left = network.join(patient.publicKey);
  const right = network.join(daughter.publicKey);
  const incoming = right.accept()[Symbol.asyncIterator]();
  const dialled = await left.connect(daughter.publicKey);
  const answered = (await incoming.next()).value as PeerStream;
  return Promise.all([
    runSession(dialled, {
      identity: patient,
      store: mine,
      view,
      isInitiator: true,
      authors: true,
      admit: admitAny,
    }),
    runSession(answered, {
      identity: daughter,
      store: theirs,
      view: FULL_VIEW,
      isInitiator: false,
      authors: true,
      admit: admitAny,
    }),
  ]);
}

describe('a grant', () => {
  it('sends only the kinds and the period it names', async () => {
    const june = makeEntries({
      deviceId: patient.deviceId,
      count: 8,
      startedAt: Date.UTC(2026, 5, 1),
    });
    const july = makeEntries({
      deviceId: patient.deviceId,
      count: 8,
      startedAt: Date.UTC(2026, 6, 1),
      seed: 3,
    });
    const grant = createGrant(patient, {
      peer: peerHex,
      view: 'full',
      kinds: ['glucose'],
      from: '2026-07-01T00:00:00Z',
      attachments: false,
    });
    const mine = createMemoryStore([...june, ...july, grant]);
    const theirs = createMemoryStore();

    const state = resolveGrantState(mine.rows.values(), daughter.publicKey, true);
    expect(state.status).toBe('active');
    await sync(mine, theirs, viewForState(state)!);

    expect(theirs.rows.size).toBe(8);
    expect([...theirs.rows.values()].every((row) => row.occurredAt >= '2026-07-01')).toBe(true);
    // The grant itself is the patient's business and does not travel.
    expect([...theirs.rows.values()].some((row) => row.kind === 'grant')).toBe(false);
  });

  it('is a fold over the log: the later grant wins', () => {
    const first = createGrant(
      patient,
      { peer: peerHex, view: 'full', attachments: true },
      Date.UTC(2026, 5, 1),
    );
    const second = createGrant(
      patient,
      { peer: peerHex, view: 'glucose_band', attachments: false },
      Date.UTC(2026, 6, 1),
    );
    expect(resolveGrant([first, second], daughter.publicKey, true)?.view).toBe('glucose_band');
    expect(resolveGrant([second, first], daughter.publicKey, true)?.view).toBe('glucose_band');
  });

  it('ends when revoked, and there is nothing further to send afterwards', () => {
    const grant = createGrant(
      patient,
      { peer: peerHex, view: 'full', attachments: true },
      Date.UTC(2026, 5, 1),
    );
    const revocation = createRevocation(
      patient,
      { mode: 'stop_sending', peer: peerHex, scope: { deviceIds: [patient.deviceId] } },
      Date.UTC(2026, 6, 1),
    );
    const state = resolveGrantState([grant, revocation], daughter.publicKey, true);
    expect(state.status).toBe('revoked');
    expect(resolveGrant([grant, revocation], daughter.publicKey, true)).toBeNull();
  });
});

/**
 * A retraction has to reach a peer under *every* grant, and until 2026-09-21 it did not.
 *
 * `projection.ts` lets a tombstone through the band view on purpose — "a peer that cannot be
 * told a row was retracted is a peer showing a reading the patient deleted". `grantView` then
 * filtered on the grant's `kinds` and period **before** handing the row to that projection,
 * against the tombstone's *own* kind and time rather than the retracted row's. A grant naming
 * `kinds: ['glucose']` dropped every retraction; so did one that ended before the patient
 * changed their mind, since a tombstone's `occurred_at` is the moment of deletion.
 *
 * The property was already asserted in `session.test.ts`, against `glucoseBandView` directly.
 * That is the bare projection and no share uses it: a share goes through `viewForState`. These
 * drive the path a share actually takes, which is the difference ADR-16 §Spike results names —
 * a test written from the design's own point of view proves the design works and never asks
 * what else is true.
 *
 * The two that must **not** travel are here for the other half: scoping a retraction by the row
 * it retracts is what keeps it from leaking that row's creation time in the ULID it names.
 *
 * ADR-16 §Two defects in the carve-out, and PLAN.md M9.
 */
describe('a retraction, under a grant', () => {
  const band = { lowMgdl: 80, highMgdl: 180 };

  /** What `src/data/repo/entries.ts` inserts on a delete: `occurred_at` is the moment of deletion. */
  function tombstoneFor(
    row: SyncEntry,
    at: number,
    options: { readonly legacy?: boolean } = {},
  ): SyncEntry {
    const iso = new Date(at).toISOString();
    return {
      id: ulid(at),
      kind: 'tombstone',
      occurredAt: iso,
      recordedAt: iso,
      deviceId: patient.deviceId,
      source: 'manual',
      supersedesId: null,
      targetId: row.id,
      payload: JSON.stringify(
        options.legacy
          ? { targetId: row.id, targetKind: row.kind }
          : { targetId: row.id, targetKind: row.kind, targetOccurredAt: row.occurredAt },
      ),
      glucoseMgdl: null,
      aiModelId: null,
      aiSuggestion: null,
    };
  }

  /** A row of a kind the band view drops and a kinds-scoped grant is not asked for. */
  function noteAt(at: number): SyncEntry {
    const iso = new Date(at).toISOString();
    return {
      id: ulid(at),
      kind: 'note',
      occurredAt: iso,
      recordedAt: iso,
      deviceId: patient.deviceId,
      source: 'manual',
      supersedesId: null,
      targetId: null,
      payload: JSON.stringify({ text: 'nothing clinical' }),
      glucoseMgdl: null,
      aiModelId: null,
      aiSuggestion: null,
    };
  }

  async function reaches(rows: readonly SyncEntry[], grant: SyncEntry, deleted: SyncEntry) {
    const mine = createMemoryStore([...rows, grant]);
    const theirs = createMemoryStore();
    const state = resolveGrantState(mine.rows.values(), daughter.publicKey, true);
    await sync(mine, theirs, viewForState(state, { band })!);
    return [...theirs.rows.values()].some(
      (row) => row.kind === 'tombstone' && row.targetId === deleted.id,
    );
  }

  const july = () =>
    makeEntries({ deviceId: patient.deviceId, count: 6, startedAt: Date.UTC(2026, 6, 1) });

  it('reaches a peer whose grant names no scope at all', async () => {
    const rows = july();
    const deleted = rows[2]!;
    const grant = createGrant(patient, { peer: peerHex, view: 'full', attachments: false });
    expect(
      await reaches([...rows, tombstoneFor(deleted, Date.UTC(2026, 7, 1))], grant, deleted),
    ).toBe(true);
  });

  it('reaches a peer on the band view, through the grant rather than the bare projection', async () => {
    const rows = july();
    const deleted = rows[2]!;
    const grant = createGrant(patient, { peer: peerHex, view: 'glucose_band', attachments: false });
    expect(
      await reaches([...rows, tombstoneFor(deleted, Date.UTC(2026, 7, 1))], grant, deleted),
    ).toBe(true);
  });

  it('reaches a peer whose grant names the kind that was deleted', async () => {
    const rows = july();
    const deleted = rows[2]!;
    // The grant in the first test of this file, and the shape a preset naming kinds produces.
    const grant = createGrant(patient, {
      peer: peerHex,
      view: 'full',
      kinds: ['glucose'],
      attachments: false,
    });
    expect(
      await reaches([...rows, tombstoneFor(deleted, Date.UTC(2026, 7, 1))], grant, deleted),
    ).toBe(true);
  });

  it('reaches a peer whose grant ended before the patient changed their mind', async () => {
    // The reading is inside the shared period. The deletion is after it, which is the only
    // order a deletion can happen in.
    const rows = july();
    const deleted = rows[2]!;
    const grant = createGrant(patient, {
      peer: peerHex,
      view: 'full',
      from: '2026-07-01T00:00:00Z',
      to: '2026-07-31T23:59:59Z',
      attachments: false,
    });
    expect(
      await reaches([...rows, tombstoneFor(deleted, Date.UTC(2026, 8, 15))], grant, deleted),
    ).toBe(true);
  });

  it('does not reach a peer who was never told the kind existed', async () => {
    const rows = july();
    const note = noteAt(Date.UTC(2026, 6, 3));
    const grant = createGrant(patient, {
      peer: peerHex,
      view: 'full',
      kinds: ['glucose'],
      attachments: false,
    });
    expect(
      await reaches([...rows, note, tombstoneFor(note, Date.UTC(2026, 7, 1))], grant, note),
    ).toBe(false);
  });

  it('does not reach a peer whose period never covered the deleted row', async () => {
    // Shared July; the deleted reading is from June, and the ULID it names would date it.
    const june = makeEntries({
      deviceId: patient.deviceId,
      count: 4,
      startedAt: Date.UTC(2026, 5, 1),
      seed: 4,
    });
    const deleted = june[1]!;
    const grant = createGrant(patient, {
      peer: peerHex,
      view: 'full',
      from: '2026-07-01T00:00:00Z',
      attachments: false,
    });
    expect(
      await reaches(
        [...june, ...july(), tombstoneFor(deleted, Date.UTC(2026, 7, 1))],
        grant,
        deleted,
      ),
    ).toBe(false);
  });

  it('reaches a peer when the tombstone predates the field, because silence is the worse error', async () => {
    // Written before `targetOccurredAt` existed. `grants.ts` treats it as in scope.
    const rows = july();
    const deleted = rows[2]!;
    const grant = createGrant(patient, {
      peer: peerHex,
      view: 'full',
      from: '2026-07-01T00:00:00Z',
      to: '2026-07-31T23:59:59Z',
      attachments: false,
    });
    const legacy = tombstoneFor(deleted, Date.UTC(2026, 8, 15), { legacy: true });
    expect(await reaches([...rows, legacy], grant, deleted)).toBe(true);
  });
});

describe('two peers, one revocation', () => {
  const son = identityFromSeed('device-son', new Uint8Array(32).fill(3));
  const sonHex = bytesToHex(son.publicKey);

  it('removing my son does not remove my daughter', () => {
    const toDaughter = createGrant(
      patient,
      { peer: peerHex, view: 'full', attachments: true },
      Date.UTC(2026, 5, 1),
    );
    const toSon = createGrant(
      patient,
      { peer: sonHex, view: 'glucose_band', attachments: false },
      Date.UTC(2026, 5, 2),
    );
    const endSon = createRevocation(
      patient,
      { mode: 'stop_and_remove', peer: sonHex, scope: { deviceIds: [patient.deviceId] } },
      Date.UTC(2026, 6, 1),
    );

    const log = [toDaughter, toSon, endSon];
    expect(resolveGrantState(log, son.publicKey, true).status).toBe('revoked');
    expect(resolveGrantState(log, daughter.publicKey, true).status).toBe('active');
    expect(resolveGrant(log, daughter.publicKey, true)?.view).toBe('full');
  });

  it('a revocation naming nobody ends every share, which stays expressible', () => {
    const toDaughter = createGrant(
      patient,
      { peer: peerHex, view: 'full', attachments: true },
      Date.UTC(2026, 5, 1),
    );
    const toSon = createGrant(
      patient,
      { peer: sonHex, view: 'full', attachments: true },
      Date.UTC(2026, 5, 2),
    );
    const stopEverything = createRevocation(
      patient,
      { mode: 'stop_sending', scope: { deviceIds: [patient.deviceId] } },
      Date.UTC(2026, 6, 1),
    );

    const log = [toDaughter, toSon, stopEverything];
    expect(resolveGrantState(log, son.publicKey, true).status).toBe('revoked');
    expect(resolveGrantState(log, daughter.publicKey, true).status).toBe('revoked');
  });
});

describe('when a patient stops sharing', () => {
  it('tells the peer, and sends nothing else with it', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 10 });
    const grant = createGrant(patient, { peer: peerHex, view: 'full', attachments: true });
    const mine = createMemoryStore([...rows, grant]);
    const theirs = createMemoryStore();

    await sync(
      mine,
      theirs,
      viewForState(resolveGrantState(mine.rows.values(), daughter.publicKey, true))!,
    );
    expect(theirs.rows.size).toBe(10);

    // She stops. The founder's call: tell them, do not alert them.
    const revocation = createRevocation(patient, {
      mode: 'stop_sending',
      peer: peerHex,
      scope: { deviceIds: [patient.deviceId] },
    });
    mine.rows.set(revocation.id, revocation);

    const state = resolveGrantState(mine.rows.values(), daughter.publicKey, true);
    expect(state.status).toBe('revoked');
    const [sent, received] = await sync(mine, theirs, viewForState(state)!);

    // Exactly one row crossed, and it is the news itself.
    expect(sent.sent.rows).toBe(1);
    expect(received.received.inserted).toBe(1);
    expect(theirs.rows.get(revocation.id)?.kind).toBe('revoke');
    // Her readings are untouched, because that is what this mode means.
    expect(theirs.rows.size).toBe(11);
    expect(received.received.revoked).toBe(0);
  });

  it('says its farewell once, and then has nothing more to say', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 5 });
    const grant = createGrant(patient, { peer: peerHex, view: 'full', attachments: true });
    const mine = createMemoryStore([...rows, grant]);
    const theirs = createMemoryStore();
    await sync(
      mine,
      theirs,
      viewForState(resolveGrantState(mine.rows.values(), daughter.publicKey, true))!,
    );

    const revocation = createRevocation(patient, {
      mode: 'stop_sending',
      peer: peerHex,
      scope: { deviceIds: [patient.deviceId] },
    });
    mine.rows.set(revocation.id, revocation);
    const view = viewForState(resolveGrantState(mine.rows.values(), daughter.publicKey, true))!;

    const [first] = await sync(mine, theirs, view);
    expect(first.sent.rows).toBe(1);

    // The patient keeps logging; none of it goes anywhere, and neither does the farewell again.
    for (const row of makeEntries({
      deviceId: patient.deviceId,
      count: 4,
      seed: 8,
      startedAt: Date.UTC(2026, 8, 1),
    })) {
      mine.rows.set(row.id, row);
    }
    const [second] = await sync(mine, theirs, view);
    expect(second.sent.rows).toBe(0);
    expect(theirs.rows.size).toBe(6);
  });

  it('carries the removal when that is the mode the patient chose', async () => {
    const rows = makeEntries({ deviceId: patient.deviceId, count: 7 });
    const grant = createGrant(patient, { peer: peerHex, view: 'full', attachments: true });
    const mine = createMemoryStore([...rows, grant]);
    const theirs = createMemoryStore();
    await sync(
      mine,
      theirs,
      viewForState(resolveGrantState(mine.rows.values(), daughter.publicKey, true))!,
    );
    expect(theirs.rows.size).toBe(7);

    const revocation = createRevocation(patient, {
      mode: 'stop_and_remove',
      peer: peerHex,
      scope: { deviceIds: [patient.deviceId], kinds: ['glucose'] },
    });
    mine.rows.set(revocation.id, revocation);

    const [, received] = await sync(
      mine,
      theirs,
      viewForState(resolveGrantState(mine.rows.values(), daughter.publicKey, true))!,
    );

    expect(received.received.revoked).toBe(7);
    // The instruction stays, so the peer can say why the readings went.
    expect(theirs.rows.size).toBe(1);
    expect([...theirs.rows.values()][0]!.kind).toBe('revoke');
  });
});

/**
 * ADR-18 §Found while writing this, defect 2.
 *
 * `kinds` was `z.string().min(1).max(40)` in both schemas, so `'glucse'` parsed cleanly and then
 * matched nothing for the life of the grant. The patient sees a share they made, the peer sees
 * an empty screen, and nothing anywhere says why.
 */
describe('the kinds a grant names', () => {
  it('refuses a kind that is not an entry kind, rather than sharing nothing under it', () => {
    // The compiler caught this typo too until 2026-10-22, when the grant's shape became the
    // substrate's and its kinds strings checked against the registry. The schema is the catch,
    // as it always was for one that arrives as data.
    expect(() =>
      createGrant(patient, { peer: peerHex, view: 'full', kinds: ['glucse'], attachments: false }),
    ).toThrow();
  });

  it('refuses a view kind, because a grant names what the patient has rather than what the peer gets', () => {
    // `view:glucose_band` is a thing this grant produces, never a thing it filters on: the
    // filter runs over the patient's own log, before any projection has happened.
    expect(() =>
      createGrant(patient, {
        peer: peerHex,
        view: 'glucose_band',
        // See above: a grant selects, a view is what it produces.
        kinds: ['view:glucose_band'],
        attachments: false,
      }),
    ).toThrow();
  });

  it('still accepts every kind a patient can actually record', () => {
    expect(() =>
      createGrant(patient, {
        peer: peerHex,
        view: 'full',
        kinds: ['glucose', 'medication', 'meal', 'lab_result'],
        attachments: false,
      }),
    ).not.toThrow();
  });
});

/**
 * What may leave the phone at all, asked of every kind rather than of two by name.
 *
 * `grantView` used to drop control rows with `row.kind === 'grant' || row.kind === 'revoke'`,
 * written when those were the only control kinds. Migration `0006_` added two more on
 * 2026-09-21 and that comparison had never heard of them, so a `full` grant would have
 * projected and sent them. `TRAVELS` is a total map over `EntryKind`, so the next kind is a
 * type error rather than a row on somebody's son's phone. *(2026-10-21, WP2: a total map per
 * modality, registered with `@cosys/record/kinds`.)*
 */
/**
 * **Whose act was it?** — the parameter `resolveGrantState` takes rather than assumes.
 *
 * A grant is something the patient *did*, and this fold decides what their device sends and
 * what their relationship screen shows. There are two ways a grant row reaches a store that is
 * not its author's, and only one of them is covered elsewhere:
 *
 * - a peer sends one — nothing does (`TRAVELS`), and the app's store refuses the kind;
 * - **a `.tappbak` carries one**, which nothing else covers. A patient's archive holds their
 *   whole `entries` table, grant rows included, and ADR-18 §1.4 lets a caregiver restore it
 *   into a held account.
 */
describe('a grant row this account did not author', () => {
  const mothersGrant = (deviceId: string): SyncEntry => ({
    id: ulid(Date.UTC(2026, 6, 10)),
    kind: 'grant',
    occurredAt: '2026-07-10T09:00:00.000+05:45',
    recordedAt: '2026-07-10T09:00:00.000+05:45',
    deviceId,
    source: 'manual',
    supersedesId: null,
    targetId: null,
    payload: JSON.stringify({ peer: peerHex, view: 'full', attachments: true }),
    glucoseMgdl: null,
    aiModelId: null,
    aiSuggestion: null,
  });

  it('is the patient’s own act on an account the patient authors in', () => {
    const state = resolveGrantState([mothersGrant(patient.deviceId)], daughter.publicKey, true);
    expect(state.status).toBe('active');
  });

  it('is nobody’s act on an account that authors nothing', () => {
    // The daughter restored her mother's `.tappbak` into a **held** account (ADR-18 §1.4).
    // Those rows are in the right database — §1's boundary holds and nothing reached the
    // daughter's own record — but a held account has granted nothing, because it authors
    // nothing (§7). Answering "active" would be wrong on a relationship screen and worse
    // anywhere it drove sending.
    const state = resolveGrantState([mothersGrant(patient.deviceId)], daughter.publicKey, false);
    expect(state.status).toBe('none');
  });

  it('still counts a grant made on a phone the patient has replaced', () => {
    // **The case a list of device ids would have broken**, and the reason this is a boolean:
    // ADR-18 §1 makes every log in one account's database the same person's, *including* one
    // restored from an older phone under a different `device_id`, which ADR-15 §4 explicitly
    // covers. Filtering by "this install's id" would fold her old grants away and report every
    // share she has as never having happened.
    const state = resolveGrantState(
      [mothersGrant('a-phone-she-replaced')],
      daughter.publicKey,
      true,
    );
    expect(state.status).toBe('active');
  });
});

describe('the control rows on a patient’s own log', () => {
  const control = (
    kind: 'grant' | 'revoke' | 'erasure_request' | 'erasure_receipt',
  ): SyncEntry => ({
    id: ulid(Date.UTC(2026, 6, 15)),
    kind,
    occurredAt: '2026-07-15T09:00:00.000+05:45',
    recordedAt: '2026-07-15T09:00:00.000+05:45',
    deviceId: patient.deviceId,
    source: 'manual',
    supersedesId: null,
    targetId: null,
    payload: JSON.stringify({}),
    glucoseMgdl: null,
    aiModelId: null,
    aiSuggestion: null,
  });

  const unscoped: GrantPayload = {
    peer: peerHex,
    view: 'full',
    attachments: true,
  };

  it('never travel, not even under a grant that names no scope at all', () => {
    const view = grantView(unscoped);
    // The widest share the app can express, and the one a preset selects by default.
    expect(view.project(control('grant'))).toBeNull();
    expect(view.project(control('revoke'))).toBeNull();
    // The two that the old two-name comparison would have let through. An erasure request is
    // the patient telling her clinic to destroy her record; this is it arriving at her son.
    expect(view.project(control('erasure_request'))).toBeNull();
    expect(view.project(control('erasure_receipt'))).toBeNull();
  });

  it('pay rows travel by their own route and never under a grant, not even an unscoped one', () => {
    // ADR-28 §11: the `pay:` class goes to a request's parties only (`pay-rows.ts`). A grant to a
    // caregiver must not carry her payment requests or their status, however wide it is.
    registerKinds(PAY_MODALITY, PAY_KIND_SPECS);
    const view = grantView(unscoped);
    for (const kind of ['pay:request', 'pay:open', 'pay:status'] as const) {
      expect(view.project({ ...control('grant'), kind })).toBeNull();
      expect(relayOf(kind)).toBe('request_parties');
    }
  });

  it('a revocation still says its farewell, which is the one exception and it is elsewhere', () => {
    const ending = control('revoke');
    const farewell = viewForState({ status: 'revoked', revocationIds: [ending.id] });
    expect(farewell?.project(ending)).toEqual(ending);
    // And only that one: another revocation, of another peer's share, is not this peer's news.
    const somebodyElses = { ...control('revoke'), id: ulid(Date.UTC(2026, 6, 16)) };
    expect(farewell?.project(somebodyElses)).toBeNull();
  });
});

/**
 * ADR-18 §3's third preset, through the grant path a real share uses.
 *
 * The unit tests in `projection.test.ts` assert what the projection produces. This one asserts
 * what arrives on the other phone, which is the only claim the patient is actually making.
 */
describe('a grant for whether medicines were taken', () => {
  const medication = (at: number, status: 'taken' | 'skipped', name: string): SyncEntry => ({
    id: ulid(at),
    kind: 'medication',
    occurredAt: new Date(at).toISOString(),
    recordedAt: new Date(at).toISOString(),
    deviceId: patient.deviceId,
    source: 'manual',
    supersedesId: null,
    targetId: null,
    payload: JSON.stringify({ name, doseText: '50 mg', status, note: 'felt rough' }),
    glucoseMgdl: null,
    aiModelId: null,
    aiSuggestion: null,
  });

  it('delivers the status and leaves the regimen on the patient’s phone', async () => {
    const readings = makeEntries({ deviceId: patient.deviceId, count: 6 });
    const doses = [
      medication(Date.UTC(2026, 6, 1, 8), 'taken', 'metformin'),
      medication(Date.UTC(2026, 6, 1, 20), 'skipped', 'sertraline'),
    ];
    const grant = createGrant(patient, {
      peer: peerHex,
      view: 'medication_taken',
      attachments: false,
    });
    const mine = createMemoryStore([...readings, ...doses, grant]);
    const hers = createMemoryStore();

    await sync(
      mine,
      hers,
      viewForState(resolveGrantState(mine.rows.values(), daughter.publicKey, true))!,
    );

    const received = [...hers.rows.values()];
    expect(received).toHaveLength(2);
    expect(received.every((row) => row.kind === 'view:medication_taken')).toBe(true);
    expect(received.map((row) => JSON.parse(row.payload).status).sort()).toEqual([
      'skipped',
      'taken',
    ]);
    // Not "her app hides the name" — the name is not in what left the phone.
    const everything = JSON.stringify(received);
    expect(everything).not.toContain('metformin');
    expect(everything).not.toContain('sertraline');
    expect(everything).not.toContain('felt rough');
    // And the readings she was not given did not travel either.
    expect(received.some((row) => row.glucoseMgdl !== null)).toBe(false);
  });

  it('is ended by a revocation naming medication, not one naming the view', async () => {
    const doses = [medication(Date.UTC(2026, 6, 1, 8), 'taken', 'metformin')];
    const grant = createGrant(patient, {
      peer: peerHex,
      view: 'medication_taken',
      attachments: false,
    });
    const mine = createMemoryStore([...doses, grant]);
    const hers = createMemoryStore();
    await sync(
      mine,
      hers,
      viewForState(resolveGrantState(mine.rows.values(), daughter.publicKey, true))!,
    );
    expect(hers.rows.size).toBe(1);

    const report = await applyRevocation(
      hers,
      createRevocation(patient, {
        mode: 'stop_and_remove',
        scope: { deviceIds: [patient.deviceId], kinds: ['medication'] },
      }),
    );
    expect(report.removed).toBe(1);
    expect(hers.rows.size).toBe(0);
  });
});

/**
 * ADR-15 §4's forwarding invariant, which nothing implemented until 2026-09-21.
 *
 * *"A device forwards only logs authored under its own identity … the daughter's phone never
 * re-shares what it received from her mother, under any view, so the patient's projection is
 * enforced by the patient's software and nobody else's."* §Rejected says the spike's
 * forward-everything behaviour is replaced by that — and `outgoing()` went on iterating every
 * device log the store held.
 *
 * The case it fails on is not exotic. It is ADR-18 §1's second hard case with one more person
 * in it: a daughter following her mother, who also shares her own record with her brother.
 */
describe('a device forwarding what it did not author', () => {
  const mother = identityFromSeed('device-mother', new Uint8Array(32).fill(9));

  it('does not, even under a grant that would otherwise send everything', async () => {
    // The daughter's phone, holding her mother's rows and a few of her own.
    const hers = makeEntries({ deviceId: daughter.deviceId, count: 5, seed: 11 });
    const mothers = makeEntries({ deviceId: mother.deviceId, count: 7, seed: 12 });
    const daughterStore = createMemoryStore([...hers, ...mothers]);
    const brotherStore = createMemoryStore();

    const network = createLoopbackNetwork();
    const left = network.join(daughter.publicKey);
    const right = network.join(patient.publicKey);
    const incoming = right.accept()[Symbol.asyncIterator]();
    const dialled = await left.connect(patient.publicKey);
    const answered = (await incoming.next()).value as PeerStream;
    await Promise.all([
      runSession(dialled, {
        identity: daughter,
        store: daughterStore,
        view: FULL_VIEW,
        // The account she is sharing from is her own, so her own logs travel.
        authors: true,
        admit: admitAny,
        isInitiator: true,
      }),
      runSession(answered, {
        identity: patient,
        store: brotherStore,
        view: FULL_VIEW,
        authors: true,
        admit: admitAny,
        isInitiator: false,
      }),
    ]);

    const received = [...brotherStore.rows.values()];
    expect(received).toHaveLength(hers.length + mothers.length);
  });

  it('sends nothing at all from a record it only holds', async () => {
    // The same phone, syncing **the held account** — which authors nothing (ADR-18 §7). There
    // is no view narrow enough to make this safe, which is why the gate is above the
    // projection rather than inside it.
    const mothers = makeEntries({ deviceId: mother.deviceId, count: 7, seed: 12 });
    const heldStore = createMemoryStore(mothers);
    const brotherStore = createMemoryStore();

    const network = createLoopbackNetwork();
    const left = network.join(daughter.publicKey);
    const right = network.join(patient.publicKey);
    const incoming = right.accept()[Symbol.asyncIterator]();
    const dialled = await left.connect(patient.publicKey);
    const answered = (await incoming.next()).value as PeerStream;
    const [sent] = await Promise.all([
      runSession(dialled, {
        identity: daughter,
        store: heldStore,
        view: FULL_VIEW,
        authors: false,
        admit: admitAny,
        isInitiator: true,
      }),
      runSession(answered, {
        identity: patient,
        store: brotherStore,
        view: FULL_VIEW,
        authors: true,
        admit: admitAny,
        isInitiator: false,
      }),
    ]);

    expect(sent.sent.rows).toBe(0);
    expect(brotherStore.rows.size).toBe(0);
    // And it still holds everything it was given: not forwarding is not forgetting.
    expect(heldStore.rows.size).toBe(mothers.length);
  });

  it('still receives, because a held account is a reader rather than a mute', async () => {
    const mothers = makeEntries({ deviceId: mother.deviceId, count: 7, seed: 12 });
    const motherStore = createMemoryStore(mothers);
    const heldStore = createMemoryStore();

    const network = createLoopbackNetwork();
    const left = network.join(mother.publicKey);
    const right = network.join(daughter.publicKey);
    const incoming = right.accept()[Symbol.asyncIterator]();
    const dialled = await left.connect(daughter.publicKey);
    const answered = (await incoming.next()).value as PeerStream;
    await Promise.all([
      runSession(dialled, {
        identity: mother,
        store: motherStore,
        view: FULL_VIEW,
        authors: true,
        admit: admitAny,
        isInitiator: true,
      }),
      runSession(answered, {
        identity: daughter,
        store: heldStore,
        view: FULL_VIEW,
        authors: false,
        admit: admitAny,
        isInitiator: false,
      }),
    ]);

    expect(heldStore.rows.size).toBe(mothers.length);
  });
});

/**
 * M9's acceptance line: **a reading the patient deletes disappears from the peer, under every
 * preset including the ones scoped by kind and by period.**
 *
 * The individual cases above each test one shape. This one is total over `GRANT_VIEWS` (since
 * 2026-10-22, every view the loaded modalities registered, which for this suite is the health
 * modality's list and the substrate's `full`), so a
 * sixth preset added in 1.1 cannot ship without answering the question — which is the failure
 * mode the acceptance line is really about. The wave-1 fix made retractions travel; this is the
 * assertion that they keep travelling as the preset list grows.
 *
 * `plan` is the one view with nothing to retract, and it is in the loop rather than excluded:
 * what the loop asserts is that the peer does not end up holding the deleted reading, and a
 * peer that was never told the reading existed satisfies that for a different reason. Excluding
 * it would be the test deciding which views are interesting.
 */
describe('a reading the patient deletes', () => {
  const band = { lowMgdl: 80, highMgdl: 180 };
  // F05: the alert view needs the default lines; a reading past none of them is never sent.
  const lines = {
    underUrgentMgdl: 54,
    underLowMgdl: 70,
    referralMgdl: 325,
    sources: { under_urgent: 'ada_2026', under_low: 'who_pen', at_or_over_referral: 'who_pen' },
  } as const;
  const june = Date.UTC(2026, 5, 15, 8);
  const deletedAt = Date.UTC(2026, 6, 20, 9);

  const reading = (): SyncEntry => ({
    id: ulid(june),
    kind: 'glucose',
    occurredAt: new Date(june).toISOString(),
    recordedAt: new Date(june).toISOString(),
    deviceId: patient.deviceId,
    source: 'manual',
    supersedesId: null,
    targetId: null,
    payload: JSON.stringify({ valueMgdl: 212, context: 'fasting' }),
    glucoseMgdl: 212,
    aiModelId: null,
    aiSuggestion: null,
  });

  const retraction = (row: SyncEntry): SyncEntry => ({
    id: ulid(deletedAt),
    kind: 'tombstone',
    occurredAt: new Date(deletedAt).toISOString(),
    recordedAt: new Date(deletedAt).toISOString(),
    deviceId: patient.deviceId,
    source: 'manual',
    supersedesId: null,
    targetId: row.id,
    payload: JSON.stringify({
      targetId: row.id,
      targetKind: row.kind,
      targetOccurredAt: row.occurredAt,
    }),
    glucoseMgdl: null,
    aiModelId: null,
    aiSuggestion: null,
  });

  /** Shares, deletes, shares again, and says what the peer is left holding. */
  async function shareThenDelete(grant: GrantPayload) {
    const row = reading();
    const grantRow = createGrant(patient, grant, Date.UTC(2026, 5, 1));
    const mine = createMemoryStore([row, grantRow]);
    const theirs = createMemoryStore();
    const view = () =>
      viewForState(resolveGrantState(mine.rows.values(), daughter.publicKey, true), {
        band,
        lines,
      })!;

    await sync(mine, theirs, view());
    const held = theirs.rows.size;

    mine.rows.set(retraction(row).id, retraction(row));
    await sync(mine, theirs, view());

    const rows = [...theirs.rows.values()];
    const carries = rows.some((one) => one.id === row.id);
    const retracted = rows.some((one) => one.kind === 'tombstone' && one.targetId === row.id);

    return {
      held,
      /**
       * Whether the peer is still **showing** the reading.
       *
       * Not "whether the row is gone". `entries` is append-only on the receiving device as
       * well (ADR-02), so a deleted reading leaves its row and gains a tombstone, and
       * `current_entries` is what resolves the two. A test that asserted the row had vanished
       * would be asserting the opposite of ADR-02.
       */
      survives: carries && !retracted,
      retracted,
    };
  }

  const GRANT_VIEWS = registeredViews().map((registered) => registered.view);

  it('names every view the health modality offers', () => {
    expect([...GRANT_VIEWS].sort()).toEqual(
      ['full', 'glucose_alert', 'glucose_band', 'medication_taken', 'plan'].sort(),
    );
  });

  it('disappears under every view a grant can name', async () => {
    for (const view of GRANT_VIEWS) {
      const result = await shareThenDelete({ peer: peerHex, view, attachments: view === 'full' });
      expect(result.survives, `the reading survived under \`${view}\``).toBe(false);
    }
  });

  it('is retracted rather than merely never sent, wherever it was sent at all', async () => {
    for (const view of GRANT_VIEWS) {
      const result = await shareThenDelete({ peer: peerHex, view, attachments: false });
      // `plan` is the one view that never carried the reading, so there is nothing to retract
      // and nothing arrives. Everywhere else the retraction has to travel, or the peer is
      // showing a reading the patient deleted.
      // `glucose_alert` is the exception, and a stated one (F05): it carries only readings past a
      // line, and a retraction cannot say what the deleted reading was, so every glucose
      // retraction travels to it. On the receiver it is inert, because there is nothing to
      // delete; what it discloses is that a reading was retracted, not what it was.
      const expected = view === 'glucose_alert' ? true : result.held > 0;
      expect(result.retracted, `no retraction reached the \`${view}\` peer`).toBe(expected);
    }
  });

  it('disappears under a grant scoped to the kind it is', async () => {
    const result = await shareThenDelete({
      peer: peerHex,
      view: 'full',
      kinds: ['glucose'],
      attachments: false,
    });
    expect(result.held).toBe(1);
    expect(result.survives).toBe(false);
  });

  it('disappears under a grant scoped to a period that covers it', async () => {
    const result = await shareThenDelete({
      peer: peerHex,
      view: 'full',
      from: '2026-06-01T00:00:00Z',
      to: '2026-06-30T00:00:00Z',
      attachments: false,
    });
    expect(result.held).toBe(1);
    // The retraction happened in July and the grant ends in June. It is scoped by the row it
    // retracts, not by itself — which is the wave-1 fix, asserted here as an acceptance rather
    // than as a regression.
    expect(result.survives).toBe(false);
  });

  it('is never sent, and so never retracted, outside the period', async () => {
    const result = await shareThenDelete({
      peer: peerHex,
      view: 'full',
      from: '2026-07-01T00:00:00Z',
      attachments: false,
    });
    expect(result.held).toBe(0);
    // The opposite defect, and the one nobody predicted: a retraction that travelled here
    // would disclose the date of a reading this peer was never entitled to know about.
    expect(result.retracted).toBe(false);
  });
});

/**
 * A correction that does not itself travel (ADR-16 §Open questions, option (a), 2026-09-24).
 *
 * The app's store hands the grant filter two local-only facts on a correction, the replaced row's
 * kind and time (`LocalCorrectionFacts`, migration `0010_`). These tests drive `grantView`
 * directly, because the question is the filter's: retract exactly when the peer holds the
 * replaced row, and never otherwise.
 */
describe('a correction that falls outside the grant', () => {
  const base: SyncEntry = {
    id: ulid(Date.UTC(2026, 8, 24, 9)),
    kind: 'meal',
    occurredAt: '2026-09-20T08:00:00.000Z',
    recordedAt: '2026-09-24T09:00:00.000Z',
    deviceId: patient.deviceId,
    source: 'manual',
    supersedesId: ulid(Date.UTC(2026, 8, 20, 8)),
    targetId: null,
    payload: JSON.stringify({ description: 'dal bhat' }),
    glucoseMgdl: null,
    aiModelId: null,
    aiSuggestion: null,
    supersededKind: 'glucose',
    supersededOccurredAt: '2026-09-20T08:00:00.000Z',
  };
  const glucoseOnly: GrantPayload = {
    peer: peerHex,
    view: 'full',
    kinds: ['glucose'],
    attachments: false,
  };

  it('retracts the replaced row when the peer holds it', () => {
    const sent = grantView(glucoseOnly).project(base);
    expect(sent).toMatchObject({ id: base.id, kind: 'tombstone', targetId: base.supersedesId });
    expect(JSON.parse(sent!.payload)).toEqual({
      targetId: base.supersedesId,
      targetKind: 'glucose',
      targetOccurredAt: '2026-09-20T08:00:00.000Z',
    });
    // Nothing of the correction: not its kind, not its payload.
    expect(JSON.stringify(sent)).not.toContain('dal bhat');
    expect(JSON.stringify(sent)).not.toContain('meal');
  });

  it('sends nothing when the replaced row was outside the grant’s kinds', () => {
    const view = grantView({ ...glucoseOnly, kinds: ['insulin'] });
    expect(view.project(base)).toBeNull();
  });

  it('sends nothing when the replaced row was outside the grant’s period', () => {
    const view = grantView({ ...glucoseOnly, from: '2026-09-21T00:00:00Z' });
    expect(view.project(base)).toBeNull();
  });

  it('sends nothing when the view never carried the replaced kind', () => {
    const plan = grantView({ peer: peerHex, view: 'plan', attachments: false });
    expect(plan.project(base)).toBeNull();
    const medication = grantView({ peer: peerHex, view: 'medication_taken', attachments: false });
    expect(medication.project(base)).toBeNull();
  });

  it('retracts a band the band view carried', () => {
    const view = grantView(
      { peer: peerHex, view: 'glucose_band', attachments: false },
      { band: { lowMgdl: 80, highMgdl: 130 } },
    );
    expect(view.project(base)).toMatchObject({ kind: 'tombstone', targetId: base.supersedesId });
  });

  it('behaves as before on a row written before the facts existed', () => {
    const legacy: SyncEntry = { ...base, supersededKind: null, supersededOccurredAt: null };
    expect(grantView(glucoseOnly).project(legacy)).toBeNull();
    const { supersededKind: _k, supersededOccurredAt: _t, ...absent } = base;
    expect(grantView(glucoseOnly).project(absent)).toBeNull();
  });

  it('never retracts a kind that does not travel', () => {
    // A full view bounded by a period, and a correction moved past its end: the one shape where
    // only the travel rule stands between the replaced row's kind and the peer.
    const bounded = grantView({
      peer: peerHex,
      view: 'full',
      attachments: false,
      to: '2026-09-20T23:59:59Z',
    });
    const moved: SyncEntry = { ...base, occurredAt: '2026-09-22T08:00:00.000Z' };
    expect(bounded.project(moved)).toMatchObject({ kind: 'tombstone' });
    expect(bounded.project({ ...moved, supersededKind: 'grant' })).toBeNull();
    expect(bounded.project({ ...moved, supersededKind: 'toString' })).toBeNull();
  });

  it('sends the correction itself when it is in scope, and no retraction beside it', () => {
    const glucose: SyncEntry = {
      ...base,
      kind: 'glucose',
      payload: JSON.stringify({ valueMgdl: 96 }),
      glucoseMgdl: 96,
    };
    expect(grantView(glucoseOnly).project(glucose)).toMatchObject({ kind: 'glucose', id: base.id });
  });

  it('never puts the local facts on the wire', async () => {
    const message: Message = {
      type: MESSAGE_TYPE.batch,
      body: { deviceId: patient.deviceId, after: null, rows: [base] },
    };
    const encoded = encodeMessage(message);
    const json = new TextDecoder().decode(encoded.subarray(5));
    expect(json).not.toContain('supersededKind');
    expect(json).not.toContain('supersededOccurredAt');
    expect(JSON.parse(json).rows[0]).toMatchObject({
      id: base.id,
      supersedesId: base.supersedesId,
    });
    // And the row the caller still holds is untouched: the strip copies.
    expect(base.supersededKind).toBe('glucose');
  });
});

describe('a correction the grant excludes', () => {
  // The review of PR #121 (2026-10-16): the retraction travels under the correction's own id, and
  // the session used to send every attachment filed under an id it had sent, so a meal photograph
  // reclassified to a document went to a peer whose grant names meals only.
  it('sends the retraction without the correction’s photographs', async () => {
    const at = Date.UTC(2026, 6, 1, 8);
    const iso = (ms: number) => new Date(ms).toISOString();
    const meal: SyncEntry = {
      id: ulid(at),
      kind: 'meal',
      occurredAt: iso(at),
      recordedAt: iso(at),
      deviceId: patient.deviceId,
      source: 'manual',
      supersedesId: null,
      targetId: null,
      payload: JSON.stringify({ size: 'usual' }),
      glucoseMgdl: null,
      aiModelId: null,
      aiSuggestion: null,
    };
    const document: SyncEntry = {
      ...meal,
      id: ulid(at + 60_000),
      kind: 'document',
      recordedAt: iso(at + 60_000),
      supersedesId: meal.id,
      payload: JSON.stringify({ title: 'a page' }),
      supersededKind: 'meal',
      supersededOccurredAt: meal.occurredAt,
    };
    const grant = createGrant(patient, {
      peer: peerHex,
      view: 'full',
      kinds: ['meal'],
      attachments: true,
    });
    const mine = createMemoryStore([meal, document, grant]);
    const page = new Uint8Array(2048).fill(7);
    await mine.putAttachment(
      {
        id: ulid(at + 61_000),
        entryId: document.id,
        mime: 'image/jpeg',
        sha256: bytesToHex(sha256(page)),
        byteSize: page.length,
        createdAt: iso(at + 61_000),
      },
      chunksOf(page),
    );
    const theirs = createMemoryStore();

    const state = resolveGrantState(mine.rows.values(), daughter.publicKey, true);
    const [sent] = await sync(mine, theirs, viewForState(state)!);

    expect(theirs.rows.get(document.id)?.kind).toBe('tombstone');
    expect(sent.sent.attachments).toBe(0);
    expect(theirs.meta.size).toBe(0);
    expect(theirs.blobs.size).toBe(0);
  });
});
