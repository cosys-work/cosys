/** This device: its key, the rows it holds, and the people it is paired with. */
import type { Host, Row } from '@app/contract';
import { bytesToHex, generateSigningKey, hexToBytes, signingPublicKey } from '@cosys/crypto';
import { identityFromSeed, type DeviceIdentity, type PeerStore, type SyncEntry } from '@cosys/peer';

import { isGenuine, previous, type Author } from './rows.ts';

export interface Peer {
  readonly key: string;
  /** Where they were reached when they were paired with. Their card says it better once it is here. */
  readonly urls: readonly string[];
  readonly relay: string | null;
  /** How far they were known to hold each device's rows, at the last live sync. */
  readonly have: Readonly<Record<string, string>>;
  /** What the last letter left for them covered, so the same one is not sent twice. */
  readonly mailed: string | null;
  readonly stopped: boolean;
}

/** The rows by which this device shares or stops sharing. They stay here, so they carry no signature. */
const isControl = (row: Row): boolean => row.kind === 'grant' || row.kind === 'revoke';

export async function openDevice(host: Host) {
  let text = await host.readSeed();
  if (text === null) {
    text = bytesToHex(generateSigningKey());
    await host.keepSeed(text);
  }
  const seed = hexToBytes(text);
  const key = bytesToHex(signingPublicKey(seed));
  const author: Author = { seed, key };
  const identity: DeviceIdentity = identityFromSeed(key, seed);
  const found = await host.readRows();
  let rows: readonly Row[] = found.filter((row) => (isControl(row) ? row.deviceId === key : isGenuine(row)));
  let peers: readonly Peer[] = JSON.parse((await host.readNote('peers')) ?? '[]');

  const listeners = new Set<(added: readonly Row[], own: boolean) => void>();
  let last: Promise<unknown> = Promise.resolve();
  /** One change at a time, whether written here or arriving: each row names the one before it. */
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const done = last.then(work);
    last = done.catch(() => {});
    return done;
  }
  async function keep(added: readonly Row[], own: boolean) {
    if (added.length === 0) return;
    await host.addRows(added);
    rows = [...rows, ...added].sort((a, b) => (a.id < b.id ? -1 : 1));
    for (const listener of listeners) listener(added, own);
  }

  const none = { rows: 0, attachments: 0 };
  const store: PeerStore = {
    async cursors() {
      const highest = new Map(rows.map(({ deviceId, id }) => [deviceId, id])); // rows are in order of id
      return [...highest].map(([deviceId, lastUlid]) => ({ deviceId, lastUlid }));
    },
    rowsSince: async (deviceId, after, limit) =>
      rows.filter((row) => row.deviceId === deviceId && row.id > (after ?? '')).slice(0, limit) as SyncEntry[],
    applyRows: (arrived) =>
      inTurn(async () => {
        const held = new Set(rows.map(({ id }) => id));
        const added = arrived.filter(({ id }) => !held.has(id) && held.add(id)) as Row[];
        await keep(added, false);
        return { inserted: added.length, skipped: arrived.length - added.length, newIds: added.map(({ id }) => id) };
      }),
    countRows: async (wanted) => rows.filter((row) => wanted(row as SyncEntry)).length,
    // Rows here are never deleted, and this starter sends no files. Both are yours to add.
    removeRows: async () => none,
    attachmentsFor: async () => [],
    hasAttachment: async () => false,
    readAttachment: async function* () {},
    putAttachment: async () => false,
  };

  return {
    key, seed, author, identity, host, store,
    /** How many rows here are not what their author signed. They are left out of everything. */
    damaged: found.length - rows.length,
    rows: () => rows,
    peers: () => peers,
    /** Writes one row of this device's own. `make` gets the rows held at that moment. */
    write: (make: (held: readonly Row[]) => Row) =>
      inTurn(async () => {
        const row = make(rows);
        await keep([row], true);
        return row;
      }),
    savePeer: (change: Pick<Peer, 'key'> & Partial<Peer>) =>
      inTurn(async () => {
        const old = peers.find((peer) => peer.key === change.key);
        const peer: Peer = { urls: [], relay: null, have: {}, mailed: null, stopped: false, ...old, ...change };
        const next = [...peers.filter((one) => one !== old), peer];
        await host.keepNote('peers', JSON.stringify(next));
        peers = next;
      }),
    /** The authors with a row missing: one that a later row of theirs names, and this device lacks. */
    gaps(): string[] {
      const held = new Set(rows.map(({ id }) => id));
      const short = rows.filter((row) => {
        const prev = isControl(row) ? null : previous(row);
        return prev != null && !held.has(prev);
      });
      return [...new Set(short.map(({ deviceId }) => deviceId))].sort();
    },
    /** Calls back after rows are added, and says whether they were written here. Returns the way to stop. */
    watch(listener: (added: readonly Row[], own: boolean) => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
export type Device = Awaited<ReturnType<typeof openDevice>>;
