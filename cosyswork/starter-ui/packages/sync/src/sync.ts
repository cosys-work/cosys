/**
 * Keeps this device and the people it is paired with up to date. It tries their own network first, then
 * a relay both can reach, and leaves a sealed letter at that relay when they are off.
 */
import type { Row, Wire } from '@app/contract';
import { bytesToHex, hexToBytes } from '@cosys/crypto';
import { fromBase64, toBase64 } from '@cosys/crypto/base64';
import { concatBytes } from '@cosys/crypto/bytes';
import { ulid } from '@cosys/crypto/ulid';
import {
  addressOf, MESSAGE_TYPE, openFromMailbox, runSession, sealForMailbox, viewForState,
  type Message, type PeerStream, type RowView, type SyncEntry,
} from '@cosys/peer';
import { syncEntrySchema } from '@cosys/record/row';

import type { Device, Peer } from './device.ts';
import { accept, invite, join, readInvite, sharesWith, stopSharing, type Pairing } from './pairing.ts';
import { collectAt, leaveAt, meetAt, waitAt } from './relay.ts';
import { cards, isGenuine, type Card } from './rows.ts';
import { greet, within, type Purpose } from './stream.ts';

export interface SyncOptions {
  /** Whether to send on rows other people wrote, or only this device's own. */
  readonly passOn: boolean;
  /** Whether to sync by itself: when it starts, after a change, and every so often. */
  readonly auto: boolean;
}
/** How a person was last reached. `waiting`: not yet, and what is written here has not left. */
export type How = 'live' | 'mail' | 'waiting';
export interface Person {
  readonly key: string;
  readonly name: string;
  readonly how: How;
}
export type Step =
  | { readonly at: 'nothing' }
  /** The invite is made, and nobody has used it yet. */
  | { readonly at: 'invited'; readonly invite: string }
  | { readonly at: 'comparing'; readonly digits: string };

const EVERY_MS = 30_000;
const ASK_AGAIN_MS = 10 * 60_000;

export function createSync(device: Device, { passOn, auto }: SyncOptions) {
  const { host, key, author, store } = device;
  const open = (url: string) => host.dial(url);
  let step: Step = { at: 'nothing' };
  let pairing: Pairing | null = null;
  let invited: ReturnType<typeof invite> | null = null;
  let urls: readonly string[] = [];
  let stopped = false;
  let changed = () => {};
  const how = new Map<string, How>();

  const cardOf = (who: string): Card | null =>
    cards.current(device.rows(), 'cosy:card').findLast(({ by }) => by === who)?.body ?? null;
  const partner = (who: string): Peer | undefined => device.peers().find((peer) => peer.key === who && !peer.stopped);

  /** Writes how this device is reached, when that has changed. */
  async function saveCard(change: { name?: string; relay?: string | null }): Promise<void> {
    const { mailboxKey, certificate } = addressOf(device.identity);
    const old = cards.current(device.rows(), 'cosy:card').find(({ by }) => by === key);
    const body = {
      name: change.name ?? old?.body.name ?? '', urls: [...urls], relay: change.relay === undefined ? (old?.body.relay ?? null) : change.relay,
      mailboxKey: toBase64(mailboxKey), certificate: toBase64(certificate),
    };
    if (body.name === '' || JSON.stringify(body) === JSON.stringify(old?.body)) return;
    await device.write((held) => cards.make(author, held, 'cosy:card', body, old ? { replaces: old.id } : {}));
  }

  // ---- one connection ----

  /** What one peer may see. A person's rows go whole or not at all, as a gap would never be filled. */
  function viewFor(peer: string): RowView | null {
    const granted = viewForState(sharesWith(device, peer));
    if (granted === null || passOn) return granted;
    return { ...granted, project: (row) => (row.deviceId === key ? granted.project(row) : null) };
  }
  const asked = new Map<string, { gaps: string; at: number }>();
  /** The authors to ask this peer for in full, because a row of theirs is missing. Not at every sync. */
  function toAskWhole(peer: string): string[] {
    const authors = device.gaps();
    const last = asked.get(peer);
    if (last?.gaps === authors.join() && Date.now() - last.at < ASK_AGAIN_MS) return [];
    asked.set(peer, { gaps: authors.join(), at: Date.now() });
    return authors;
  }
  async function session(stream: PeerStream, isInitiator: boolean): Promise<void> {
    const peer = bytesToHex(stream.remoteKey);
    const own = cards.current(device.rows(), 'cosy:card').find(({ by }) => by === key);
    const result = await runSession(stream, {
      identity: device.identity, store, view: viewFor(peer), isInitiator,
      authors: true, admit: isGenuine, askWhole: toAskWhole(peer),
      countHeld: false, // ids only move forward here, and `prev` shows what a count cannot
      owedRows: device.rows().filter(({ id }) => id === own?.id) as SyncEntry[], // the card goes straight to them, outside the view
    });
    if (result.status !== 'complete') throw new Error('The connection dropped. What arrived is kept.');
    const have = Object.fromEntries(result.peerHave.flatMap((held) => (held.lastUlid ? [[held.deviceId, held.lastUlid]] : [])));
    await device.savePeer({ key: peer, have });
    how.set(peer, 'live');
  }

  /** Answers the people this device is paired with, and whoever holds the invite it is showing. */
  async function answer(wire: Wire): Promise<void> {
    const { stream, purpose, from } = await greet(wire, key, null);
    if (purpose === 'pair' && invited) await invited.answer(stream);
    else if (purpose === 'sync' && partner(from)) await session(stream, false);
    else await stream.close();
    changed();
  }
  const answerSoon = (wire: Wire) => void answer(wire).catch(() => wire.close());

  /** Reaches a device at its own addresses, then through its relay. */
  async function reach(to: { key: string; urls: readonly string[]; relay: string | null }, purpose: Purpose): Promise<PeerStream> {
    const ways = [
      ...to.urls.slice(0, 4).map((url) => () => within(2_000, open(url), `no answer from ${url}`)),
      ...(to.relay ? [() => meetAt(open, to.relay!, to.key)] : []),
    ];
    let problem = new Error('There is no way to reach them yet.');
    for (const way of ways) {
      try {
        const { stream, from } = await greet(await way(), key, purpose);
        if (from === to.key) return stream;
        await stream.close();
      } catch (error) {
        problem = error instanceof Error ? error : new Error(String(error));
      }
    }
    throw problem;
  }

  // ---- mail ----

  /**
   * Leaves a letter with everything the peer lacked at the last live sync. It always starts there, and
   * not where the last letter ended: a letter can be lost, and rows after a gap would hide the gap.
   */
  async function mail(peer: Peer): Promise<boolean> {
    const card = cardOf(peer.key);
    if (!card?.relay) return false;
    const cursors = JSON.stringify(await store.cursors());
    if (cursors === peer.mailed) return true;
    const view = viewFor(peer.key);
    let count = 0;
    async function* messages(): AsyncIterable<Message> {
      for (const { deviceId } of await store.cursors()) {
        for (let after = peer.have[deviceId] ?? null; ; ) {
          const held = await store.rowsSince(deviceId, after, 200);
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
    if (count > 0) await leaveAt(open, card.relay, author, peer.key, concatBytes(parts));
    await device.savePeer({ key: peer.key, mailed: cursors });
    return true;
  }

  async function take(letter: Uint8Array): Promise<void> {
    let rows: SyncEntry[] = [];
    try {
      const { senderIdentityKey, messages } = await openFromMailbox(device.identity, (async function* () { yield letter; })());
      if (!partner(bytesToHex(senderIdentityKey))) return;
      const held = new Map((await store.cursors()).map((cursor) => [cursor.deviceId, cursor.lastUlid]));
      const begun = new Set<string>();
      for await (const message of messages) {
        if (message.type !== MESSAGE_TYPE.batch) continue;
        // Rows that begin after more than this device holds would leave a gap, so wait for the rest.
        const { deviceId, after } = message.body;
        if (!begun.has(deviceId) && after !== null && after > (held.get(deviceId) ?? '')) continue;
        begun.add(deviceId);
        rows.push(...message.body.rows.map((row) => syncEntrySchema.parse(row)).filter(isGenuine));
      }
    } catch {
      rows = []; // Not a letter this device can read. The next one from the same person covers it.
    }
    // A failure here is this device's own, so the letter stays at the relay for the next time.
    await store.applyRows(rows);
  }

  // ---- everyone ----

  let running: Promise<void> | null = null;
  let again = false;
  async function everyone(): Promise<void> {
    const relay = cardOf(key)?.relay;
    if (relay) await collectAt(open, relay, author, take).catch(() => {}); // it may be down, and the peers still answer
    await Promise.all(
      device.peers().filter((peer) => !peer.stopped).map(async (peer) => {
        const card = cardOf(peer.key);
        try {
          await session(await reach({ key: peer.key, urls: card?.urls ?? peer.urls, relay: card?.relay ?? peer.relay }, 'sync'), true);
        } catch {
          how.set(peer.key, (await mail(peer).catch(() => false)) ? 'mail' : 'waiting');
        }
        changed();
      }),
    );
  }
  /** Reaches everyone once. Asked while that is going on, it goes round once more after. */
  function sync(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        await everyone();
      } while (again && !stopped);
    })().finally(() => (running = null));
    return running;
  }

  // ---- being reached ----

  let waitingAt: { url: string; wire: Wire | null; over: boolean } | null = null;
  /** Waits at the relay, one connection after another, until told to wait elsewhere. */
  function waitAtRelay(url: string | null): void {
    if (waitingAt?.url === url) return;
    if (waitingAt) {
      waitingAt.over = true;
      waitingAt.wire?.close();
    }
    waitingAt = null;
    if (!url) return;
    const here = (waitingAt = { url, wire: null as Wire | null, over: false });
    void (async () => {
      let pause = 1_000;
      while (!here.over && !stopped) {
        try {
          const wire = await waitAt(open, url, author, (ready) => {
            here.wire = ready;
            pause = 1_000;
            if (here.over || stopped) ready.close();
          });
          here.wire = null;
          answerSoon(wire);
        } catch {
          await new Promise((next) => setTimeout(next, pause));
          pause = Math.min(pause * 2, 30_000);
        }
      }
    })();
  }

  let soon: ReturnType<typeof setTimeout> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const syncSoon = () => {
    if (!auto || stopped) return;
    clearTimeout(soon);
    soon = setTimeout(() => void sync(), 300);
  };
  // What arrived is passed on as well, and a sync that brings nothing new ends it.
  const unwatch = device.watch((added: readonly Row[], own) => {
    if (own || passOn) if (added.some(({ kind }) => kind !== 'cosy:card')) syncSoon();
    changed();
  });

  async function compare(found: Pairing): Promise<void> {
    pairing = found;
    step = { at: 'comparing', digits: found.digits };
    changed();
  }

  return {
    step: (): Step => step,
    name: (): string => cardOf(key)?.name ?? '',
    relay: (): string => cardOf(key)?.relay ?? '',
    people: (): Person[] =>
      device.peers().filter((peer) => !peer.stopped)
        .map((peer) => ({ key: peer.key, name: cardOf(peer.key)?.name ?? peer.key.slice(0, 8), how: how.get(peer.key) ?? 'waiting' as const }))
        .sort((a, b) => (a.key < b.key ? -1 : 1)),
    /** Calls back when any of these may have changed. */
    watch: (listener: () => void) => void (changed = listener),

    async start(): Promise<void> {
      urls = (await host.listen?.(answerSoon).catch(() => [])) ?? [];
      await saveCard({});
      waitAtRelay(cardOf(key)?.relay ?? null);
      if (!auto) return;
      timer = setInterval(() => void sync(), EVERY_MS);
      void sync();
    },
    async introduce(change: { name?: string; relay?: string | null }): Promise<void> {
      if (change.relay && !/^wss?:\/\/./.test(change.relay)) throw new Error('The address of a relay starts with ws:// or wss://.');
      await saveCard(change);
      waitAtRelay(cardOf(key)?.relay ?? null);
      syncSoon();
    },
    invite(): void {
      if (!cardOf(key)) throw new Error('Write your name first, so they know who you are.');
      const made = invite(device);
      invited = made;
      pairing = null;
      step = { at: 'invited', invite: made.text };
      void made.joined.then((found) => (invited === made ? compare(found) : undefined));
      changed();
    },
    async join(text: string): Promise<void> {
      if (!cardOf(key)) throw new Error('Write your name first, so they know who you are.');
      const read = readInvite(text);
      if (read.key === key) throw new Error('That is your own invite. Give it to someone else.');
      invited = null;
      await compare(await join(device, read, await reach(read, 'pair')));
    },
    /** What the person said about the two numbers. Null leaves the pairing without an answer. */
    async answer(same: boolean): Promise<void> {
      const found = pairing;
      pairing = invited = null;
      step = { at: 'nothing' };
      if (found && same) {
        await accept(device, found.peer);
        syncSoon();
      }
      changed();
    },
    stopSharing: (who: string): Promise<void> => stopSharing(device, who),
    sync,
    dispose(): void {
      stopped = true;
      clearTimeout(soon);
      clearInterval(timer);
      unwatch();
      waitAtRelay(null);
    },
  };
}
export type Sync = ReturnType<typeof createSync>;
