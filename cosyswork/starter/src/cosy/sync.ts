/** Keeps this device and the people it paired with up to date: live when it can, by mail when not. */
import { bytesToHex, hexToBytes } from '@cosys/crypto';
import { fromBase64, toBase64 } from '@cosys/crypto/base64';
import { concatBytes } from '@cosys/crypto/bytes';
import { ulid } from '@cosys/crypto/ulid';
import {
  addressOf, MESSAGE_TYPE, openFromMailbox, runSession, sealForMailbox, viewForState,
  type Message, type PeerStream, type RowView, type SyncEntry, type SyncResult,
} from '@cosys/peer';
import { syncEntrySchema } from '@cosys/record/row';

import { mailboxAt } from './mailbox.ts';
import { connect, listen } from './net.ts';
import { sharesWith } from './pairing.ts';
import { cards, isGenuine, type Card, type Device } from './rows.ts';
import type { Peer } from './store.ts';

export interface SyncOptions {
  /** Whether to send on rows other people wrote, or only this device's own. */
  readonly passOn: boolean;
}

/** Writes how this device is reached, when that has changed. */
export function saveCard(device: Device, card: Pick<Card, 'name' | 'host' | 'port' | 'mailbox'>): void {
  const { mailboxKey, certificate } = addressOf(device.identity);
  const body = { ...card, mailboxKey: toBase64(mailboxKey), certificate: toBase64(certificate) };
  const old = cards.current(device, 'cosy:card').find((held) => held.by === device.key);
  if (old && JSON.stringify(old.body) === JSON.stringify(body)) return;
  cards.write(device, 'cosy:card', body, old ? { replaces: old.id } : {});
}
export const cardOf = (device: Device, key: string): Card | null =>
  cards.current(device, 'cosy:card').findLast((card) => card.by === key)?.body ?? null;

/** What one peer may see. A person's rows go whole or not at all, as a gap would never be filled. */
function viewFor(device: Device, peer: string, { passOn }: SyncOptions): RowView | null {
  const granted = viewForState(sharesWith(device, peer));
  if (granted === null || passOn) return granted;
  return { ...granted, project: (row) => (row.deviceId === device.key ? granted.project(row) : null) };
}

const ASK_AGAIN_MS = 10 * 60_000;
const asked = new WeakMap<Device, Map<string, { gaps: string; at: number }>>();
/** The authors to ask this peer for in full, because a row of theirs is missing. Not at every sync. */
function toAskWhole(device: Device, peer: string): string[] {
  const authors = device.store.gaps();
  const gaps = authors.join();
  const byPeer = asked.get(device) ?? new Map();
  asked.set(device, byPeer);
  const last = byPeer.get(peer);
  if (last?.gaps === gaps && Date.now() - last.at < ASK_AGAIN_MS) return [];
  byPeer.set(peer, { gaps, at: Date.now() });
  return authors;
}

async function session(device: Device, stream: PeerStream, isInitiator: boolean, options: SyncOptions): Promise<SyncResult> {
  const peer = bytesToHex(stream.remoteKey);
  const own = device.store.current('cosy:card').filter((row) => row.deviceId === device.key);
  const result = await runSession(stream, {
    identity: device.identity, store: device.store, view: viewFor(device, peer, options),
    authors: true, admit: isGenuine, isInitiator,
    askWhole: toAskWhole(device, peer),
    countHeld: false, // ids only move forward here, and `prev` shows what a count cannot
    owedRows: own, // the card goes straight to the people paired with, outside the view
  });
  if (result.status !== 'complete') throw new Error('the connection dropped; what arrived is kept');
  const have = Object.fromEntries(result.peerHave.flatMap((c) => (c.lastUlid ? [[c.deviceId, c.lastUlid]] : [])));
  const name = cardOf(device, peer)?.name;
  device.store.savePeer({ key: peer, have, ...(name ? { name } : {}) });
  return result;
}

const partner = (device: Device, key: string): Peer | undefined =>
  device.store.peers().find((peer) => peer.key === key && !peer.stopped);

/** Answers the people this device has paired with, and nobody else. */
export const answer = (device: Device, port: number, options: SyncOptions) =>
  listen(device.key, port, async (stream, purpose) => {
    if (purpose === 'sync' && partner(device, bytesToHex(stream.remoteKey))) await session(device, stream, false, options);
    else await stream.close();
  });

/**
 * Leaves a letter with everything the peer lacked at the last live sync. It always starts there, and
 * not where the last letter ended: a letter can be lost, and rows after a gap would hide the gap.
 */
async function mail(device: Device, peer: Peer, options: SyncOptions): Promise<boolean> {
  const card = cardOf(device, peer.key);
  if (!card?.mailbox) return false;
  const cursors = JSON.stringify(await device.store.cursors());
  if (cursors === peer.mailed) return true;
  const view = viewFor(device, peer.key, options);
  let count = 0;
  async function* messages(): AsyncIterable<Message> {
    for (const { deviceId } of await device.store.cursors()) {
      for (let after = peer.have[deviceId] ?? null; ; ) {
        const held = await device.store.rowsSince(deviceId, after, 200);
        if (held.length === 0) break;
        const rows = held.map((row) => view?.project(row)).filter((row): row is SyncEntry => row != null);
        count += rows.length;
        if (rows.length > 0) yield { type: MESSAGE_TYPE.batch, body: { deviceId, after, rows } };
        after = held.at(-1)!.id;
      }
    }
    yield { type: MESSAGE_TYPE.done };
  }
  const address = {
    identityKey: hexToBytes(peer.key), mailboxKey: fromBase64(card.mailboxKey), certificate: fromBase64(card.certificate),
  };
  const parts: Uint8Array[] = [];
  for await (const part of sealForMailbox(device.identity, address, messages(), ulid())) parts.push(part);
  if (count > 0) await mailboxAt(device, card.mailbox, peer.key).leave(concatBytes(parts));
  device.store.savePeer({ key: peer.key, mailed: cursors });
  return true;
}

/** Takes in the letters left for this device. Each is removed only once its rows are stored. */
export async function collect(device: Device): Promise<number> {
  const url = cardOf(device, device.key)?.mailbox;
  if (!url) return 0;
  const box = mailboxAt(device, url, device.key);
  let added = 0;
  for (const file of await box.list()) {
    const letter = await box.read(file);
    try {
      const { senderIdentityKey, messages } = await openFromMailbox(device.identity, (async function* () { yield letter; })());
      if (partner(device, bytesToHex(senderIdentityKey))) {
        const held = new Map((await device.store.cursors()).map((cursor) => [cursor.deviceId, cursor.lastUlid]));
        const begun = new Set<string>();
        const rows: SyncEntry[] = [];
        for await (const message of messages) {
          if (message.type !== MESSAGE_TYPE.batch) continue;
          // Rows that begin after more than this device holds would leave a gap, so wait for the rest.
          const { deviceId, after } = message.body;
          if (!begun.has(deviceId) && after !== null && after > (held.get(deviceId) ?? '')) continue;
          begun.add(deviceId);
          rows.push(...message.body.rows.map((row) => syncEntrySchema.parse(row)).filter(isGenuine));
        }
        added += (await device.store.applyRows(rows)).inserted;
      }
    } catch {
      // Not a letter this device can read. The next one from the same person covers it.
    }
    await box.remove(file);
  }
  return added;
}

export interface Outcome {
  readonly peer: Peer;
  readonly how: 'live' | 'mail' | 'waiting';
  readonly problem?: string;
}
/** Collects mail, then reaches each peer: directly, or with a letter if they are off. */
export async function syncAll(device: Device, options: SyncOptions): Promise<Outcome[]> {
  await collect(device).catch(() => 0); // the mailbox may be down, and the peers may still answer
  return Promise.all(
    device.store.peers().filter((peer) => !peer.stopped).map(async (peer): Promise<Outcome> => {
      try {
        const at = cardOf(device, peer.key) ?? peer;
        if (!at.host || !at.port) throw new Error('they have not connected yet');
        await session(device, await connect(device.key, { host: at.host, port: at.port }, 'sync'), true, options);
        return { peer: partner(device, peer.key) ?? peer, how: 'live' };
      } catch (error) {
        const problem = error instanceof Error ? error.message : String(error);
        const left = await mail(device, peer, options).catch(() => false);
        return { peer, how: left ? 'mail' : 'waiting', problem };
      }
    }),
  );
}
