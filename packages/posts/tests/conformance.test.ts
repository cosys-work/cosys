import { bytesToHex } from '@cosys/crypto';
import { concatBytes } from '@cosys/crypto/bytes';
import {
  addressOf,
  createLoopbackNetwork,
  createMemoryMailbox,
  createMemoryStore,
  FULL_VIEW,
  grantView,
  identityFromSeed,
  MESSAGE_TYPE,
  openFromMailbox,
  admitAny,
  runSession,
  sealForMailbox,
  syncEntrySchema,
  type DeviceIdentity,
  type Message,
  type PeerStream,
  type RowView,
  type SyncEntry,
} from '@cosys/peer';
import { signAssertion, verifyAssertion } from '@cosys/peer/src/assertions';
import { registerKinds } from '@cosys/record/kinds';
import type { Incidence } from '@cosys/record/refs';
import type { AssertPayload } from '@cosys/record/schema/assert';
import { describe, expect, it } from 'vitest';

import { audienceRoute, cohortMembers } from '../src/audience.ts';
import { createPost } from '../src/create.ts';
import { feedOf, type IncidenceIndex } from '../src/feed.ts';
import type { PostLookup } from '../src/gate.ts';
import { postRefs } from '../src/refs.ts';

/**
 * The handoff's conformance test for WP3: **a post deposited by unit A reaches unit B's incidence
 * index under `audience` and never reaches C**, and a post citing a record is refused at the gate.
 *
 * Four units: A and B are members of cohort K, which signed a `paired_with` about each; C is not,
 * and C holds a `full` grant from A, which is the case that matters, because an ordinary grant is
 * the way every other row reaches a peer. The transports are the substrate's own: a mailbox
 * deposit, sealed to each peer, and a direct session over the loopback. Nothing here loads a
 * modality but this one.
 */

registerKinds('test-record', { test_record: { travels: true } });

const seed = (n: number) => new Uint8Array(32).fill(n);
const A = identityFromSeed('device-a', seed(1));
const B = identityFromSeed('device-b', seed(2));
const C = identityFromSeed('device-c', seed(3));
const K = identityFromSeed('cohort-k', seed(4));
const hex = (identity: DeviceIdentity) => bytesToHex(identity.publicKey);
const NOW = Date.UTC(2026, 9, 22, 6, 0, 0);

/** K's word that each of A and B is in it, as the author's phone holds and checks it. */
function membership(member: DeviceIdentity, n: number): { id: string; payload: AssertPayload } {
  const at = new Date(NOW - 60_000).toISOString();
  const row = signAssertion(
    { id: `01K8000000000000000000000${n}`, deviceId: K.deviceId, occurredAt: at, recordedAt: at },
    {
      claim: 'paired_with',
      refs: [{ role: 'subject', to: hex(member), kind: 'key' }],
      validFrom: at,
    },
    K.secretKey,
  );
  const verified = verifyAssertion(row, { receiver: hex(A), clinics: [], now: NOW });
  if (!('payload' in verified))
    throw new Error(`the membership did not verify: ${verified.refused}`);
  return { id: row.id, payload: verified.payload };
}
const cohorts = cohortMembers([membership(A, 1), membership(B, 2)], NOW);

/** A's store, read by the gate and the route. */
function lookupOver(
  rows: readonly SyncEntry[],
  blobs: ReadonlyMap<string, readonly string[]> = new Map(),
) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const lookup: PostLookup & { rowOf(id: string): SyncEntry | undefined } = {
    kindOf: (id) => byId.get(id)?.kind,
    kindsCarrying: (sha) =>
      [...blobs].filter(([, shas]) => shas.includes(sha)).map(([id]) => byId.get(id)!.kind),
    rowOf: (id) => byId.get(id),
  };
  return { lookup, attachmentsOf: (id: string) => blobs.get(id) ?? [] };
}

/** An incidence index over the rows a peer received, as its `entry_refs` would hold them. */
function indexOver(
  rows: Iterable<SyncEntry>,
): IncidenceIndex & { readonly all: readonly Incidence[] } {
  const refs = new Map<string, Incidence[]>();
  for (const row of rows) refs.set(row.id, postRefs(row));
  return {
    all: [...refs.values()].flat(),
    async naming(to, roles) {
      return [...refs].flatMap(([entryId, incidences]) =>
        incidences
          .filter((ref) => ref.to === to && roles.includes(ref.role))
          .map((ref) => ({ entryId, role: ref.role })),
      );
    },
    async incidencesOf(entryId) {
      return refs.get(entryId) ?? [];
    },
  };
}

async function* messages(...list: readonly Message[]): AsyncIterable<Message> {
  for (const message of list) yield message;
}
async function* chunks(blob: Uint8Array): AsyncIterable<Uint8Array> {
  yield blob;
}
async function bytesOf(source: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const part of source) parts.push(part);
  return concatBytes(parts);
}

/** What A deposits for one peer under one view, and what that peer applies when it collects. */
async function depositAndCollect(rows: readonly SyncEntry[], peer: DeviceIdentity, view: RowView) {
  const sent = rows.map((row) => view.project(row)).filter((row): row is SyncEntry => row !== null);
  const mailbox = createMemoryMailbox();
  if (sent.length > 0) {
    const blob = await bytesOf(
      sealForMailbox(
        A,
        addressOf(peer),
        messages({
          type: MESSAGE_TYPE.batch,
          body: { deviceId: A.deviceId, after: null, rows: sent },
        }),
        `posts-${hex(peer).slice(0, 8)}`,
      ),
    );
    await mailbox.deposit(blob);
  }
  const store = createMemoryStore();
  for (const item of await mailbox.collect()) {
    const delivery = await openFromMailbox(peer, chunks(item.blob));
    for await (const message of delivery.messages) {
      if (message.type !== MESSAGE_TYPE.batch) continue;
      await store.applyRows(message.body.rows.map((row) => syncEntrySchema.parse(row)));
    }
  }
  return store;
}

/** A's view for one peer: the peer's grant, if any, inside the audience route. */
function viewFor(peer: DeviceIdentity, rows: readonly SyncEntry[], grant: RowView | null) {
  const nothing: RowView = { name: 'none', attachments: false, project: () => null };
  return audienceRoute(
    { peer: hex(peer), self: hex(A), device: A.deviceId, cohorts, ...lookupOver(rows) },
    grant ?? nothing,
  );
}

const author = { key: hex(A), deviceId: A.deviceId };

describe('a post to a cohort', () => {
  const reading: SyncEntry = {
    id: '01K8100000000000000000000A',
    kind: 'test_record',
    occurredAt: new Date(NOW).toISOString(),
    recordedAt: new Date(NOW).toISOString(),
    deviceId: A.deviceId,
    source: 'manual',
    supersedesId: null,
    targetId: null,
    payload: '{"value":140}',
    glucoseMgdl: null,
    aiModelId: null,
    aiSuggestion: null,
  };
  const empty = lookupOver([reading]).lookup;
  const post = createPost(
    author,
    { audience: [hex(K)], text: 'Walked to the temple and back.' },
    empty,
    NOW,
  );
  const rows = [reading, post];
  const fullGrantForC = grantView({ peer: hex(C), view: 'full', attachments: true });

  it('reaches a member’s incidence index under audience, with its author, by the mailbox', async () => {
    const atB = await depositAndCollect(rows, B, viewFor(B, rows, null));
    expect([...atB.rows.keys()]).toEqual([post.id]);
    const index = indexOver(atB.rows.values());
    expect(index.all).toEqual(
      expect.arrayContaining([
        { role: 'audience', to: hex(K), kind: 'key' },
        { role: 'author', to: hex(A), kind: 'key' },
      ]),
    );
    expect(await feedOf(index, hex(B), [hex(K)])).toEqual([{ entryId: post.id, author: hex(A) }]);
  });

  it('never reaches a unit outside its audience, even one holding a full grant', async () => {
    const atC = await depositAndCollect(rows, C, viewFor(C, rows, fullGrantForC));
    // The grant still carries what a grant carries; the post is not among it.
    expect([...atC.rows.keys()]).toEqual([reading.id]);
    expect(await feedOf(indexOver(atC.rows.values()), hex(C), [])).toEqual([]);
  });

  it('reaches its author’s other device, which is in no audience of its own', async () => {
    const atAuthor = audienceRoute(
      { peer: hex(A), self: hex(A), device: A.deviceId, cohorts: new Map(), ...lookupOver(rows) },
      {
        name: 'none',
        attachments: false,
        project: () => null,
      },
    );
    expect(atAuthor.project(post)).toBe(post);
  });

  it('reaches a member by a direct session too, and nobody else', async () => {
    const network = createLoopbackNetwork();
    const left = network.join(A.publicKey);
    const right = network.join(B.publicKey);
    const incoming = right.accept()[Symbol.asyncIterator]();
    const dialled = await left.connect(B.publicKey);
    const answered = (await incoming.next()).value as PeerStream;
    const mine = createMemoryStore(rows);
    const theirs = createMemoryStore();
    await Promise.all([
      runSession(dialled, {
        identity: A,
        store: mine,
        view: viewFor(B, rows, null),
        isInitiator: true,
        authors: true,
        admit: admitAny,
      }),
      runSession(answered, {
        identity: B,
        store: theirs,
        view: FULL_VIEW,
        isInitiator: false,
        authors: true,
        admit: admitAny,
      }),
    ]);
    expect([...theirs.rows.keys()]).toEqual([post.id]);
  });

  it('is retracted where it went, and the retraction tells nobody else it existed', async () => {
    const retraction: SyncEntry = {
      ...post,
      id: '01K8200000000000000000000A',
      kind: 'tombstone',
      targetId: post.id,
      payload: JSON.stringify({ targetId: post.id, targetKind: 'public:post' }),
    };
    const later = [...rows, retraction];
    const atB = await depositAndCollect(later, B, viewFor(B, later, null));
    expect([...atB.rows.keys()].sort()).toEqual([post.id, retraction.id].sort());
    const atC = await depositAndCollect(later, C, viewFor(C, later, fullGrantForC));
    expect([...atC.rows.keys()]).toEqual([reading.id]);
  });
});

describe('a post that cites a record', () => {
  it('is refused at the gate on its way out, even if it was written without one', async () => {
    const reading: SyncEntry = {
      id: '01K8300000000000000000000A',
      kind: 'test_record',
      occurredAt: new Date(NOW).toISOString(),
      recordedAt: new Date(NOW).toISOString(),
      deviceId: A.deviceId,
      source: 'manual',
      supersedesId: null,
      targetId: null,
      payload: '{"value":140}',
      glucoseMgdl: null,
      aiModelId: null,
      aiSuggestion: null,
    };
    // Written by something other than `createPost`, which would have refused it.
    const citing: SyncEntry = {
      ...reading,
      id: '01K8300000000000000000000B',
      kind: 'public:post',
      payload: JSON.stringify({
        refs: [
          { role: 'audience', to: hex(K), kind: 'key' },
          { role: 'author', to: hex(A), kind: 'key' },
          { role: 'reply_to', to: reading.id, kind: 'entry' },
        ],
        text: 'Look at this one.',
      }),
    };
    const rows = [reading, citing];
    const atB = await depositAndCollect(rows, B, viewFor(B, rows, null));
    expect(atB.rows.size).toBe(0);
  });

  it('is refused when it carries a photograph the record carries', async () => {
    const reading: SyncEntry = {
      id: '01K8400000000000000000000A',
      kind: 'test_record',
      occurredAt: new Date(NOW).toISOString(),
      recordedAt: new Date(NOW).toISOString(),
      deviceId: A.deviceId,
      source: 'manual',
      supersedesId: null,
      targetId: null,
      payload: '{}',
      glucoseMgdl: null,
      aiModelId: null,
      aiSuggestion: null,
    };
    const post = createPost(
      author,
      { audience: [hex(B)], text: 'My breakfast.' },
      lookupOver([reading]).lookup,
      NOW,
    );
    const photo = 'ab'.repeat(32);
    const rows = [reading, post];
    const shared = lookupOver(
      rows,
      new Map([
        [reading.id, [photo]],
        [post.id, [photo]],
      ]),
    );
    const own = lookupOver(rows, new Map([[post.id, [photo]]]));
    const view = (options: typeof own) =>
      audienceRoute(
        { peer: hex(B), self: hex(A), device: A.deviceId, cohorts, ...options },
        FULL_VIEW,
      );
    expect(view(shared).project(post)).toBeNull();
    expect(view(own).project(post)).toBe(post);
  });
});
