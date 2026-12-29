/**
 * Two people pair by passing an invite, then comparing a number. The number is what protects them:
 * somebody in the middle of the connection cannot make both screens show the same one.
 */
import { bytesToHex, hexToBytes } from '@cosys/crypto';
import { fromBase64, toBase64 } from '@cosys/crypto/base64';
import { fromUtf8, utf8 } from '@cosys/crypto/bytes';
import {
  answerPairing, createGrant, createPairingNonce, createPairingSecret, createRevocation, dialPairing,
  opensCommitment, pairingCommitment, pairingConfirmation, resolveGrantState, secretsEqual, type PeerStream,
} from '@cosys/peer';
import { nextRowTime } from '@cosys/record/timeline';
import { z } from 'zod';

import type { Device } from './device.ts';
import { cards } from './rows.ts';

const hex = (bytes: number) => z.string().regex(new RegExp(`^[0-9a-f]{${bytes * 2}}$`));
const { urls, relay } = z.object({ urls: z.array(z.string().max(300)).max(4), relay: z.string().max(300).nullable() }).shape;
const inviteSchema = z.object({ key: hex(32), commitment: z.string(), secret: hex(16), urls, relay });
export type Invite = z.infer<typeof inviteSchema>;

export function readInvite(text: string): Invite {
  try {
    return inviteSchema.parse(JSON.parse(fromUtf8(fromBase64(text.replaceAll(/\s/g, '')))));
  } catch {
    throw new Error('That is not a whole invite.');
  }
}

const ownRows = (device: Device) => device.rows().filter(({ deviceId }) => deviceId === device.key);
const now = (device: Device) => nextRowTime({ now: Date.now(), own: ownRows(device).at(-1)?.id ?? null, others: null });
export const sharesWith = (device: Device, peer: string) =>
  resolveGrantState(ownRows(device).filter(({ kind }) => kind === 'grant' || kind === 'revoke') as never, peer, true);

/** Shares this device's rows with someone, once the person here has said the numbers are the same. */
export async function accept(device: Device, peer: { key: string; urls?: string[]; relay?: string | null }): Promise<void> {
  await device.write(() => createGrant(device.identity, { peer: peer.key, view: 'full', attachments: true }, now(device)));
  await device.savePeer({ ...peer, stopped: false });
}
/** Stops sharing with someone. They keep what they already have. */
export async function stopSharing(device: Device, peer: string): Promise<void> {
  await device.write(() =>
    createRevocation(device.identity, { mode: 'stop_sending', peer, scope: { deviceIds: [device.key] } }, now(device)));
  await device.savePeer({ key: peer, stopped: true });
}

export interface Pairing {
  readonly peer: { key: string; urls?: string[]; relay?: string | null };
  /** What both screens must show. */
  readonly digits: string;
}

/** An invite for one person. Hand it each connection that comes to pair, until `joined` gives who came. */
export function invite(device: Device) {
  const card = cards.current(device.rows(), 'cosy:card').find(({ by }) => by === device.key)?.body;
  const nonce = createPairingNonce();
  const secret = createPairingSecret();
  let resolve = (_: Pairing) => {};
  const joined = new Promise<Pairing>((done) => (resolve = done));
  let taken = false;
  const text = toBase64(utf8(JSON.stringify({
    key: device.key, commitment: pairingCommitment(device.identity.publicKey, nonce), secret,
    urls: [...(card?.urls ?? [])], relay: card?.relay ?? null,
  } satisfies Invite)));
  async function answer(stream: PeerStream): Promise<void> {
    const claimed = bytesToHex(stream.remoteKey);
    let theirs = false;
    const frame = await answerPairing(stream, async (dial) => {
      if (!secretsEqual(dial.secret, secret) || dial.joiner !== claimed || claimed === device.key)
        return { kind: 'refused', reason: 'no_invite' };
      if (taken) return { kind: 'refused', reason: 'already_used' };
      taken = theirs = true;
      return { kind: 'reveal', nonce };
    });
    if (!theirs || !frame) return;
    const { digits } = pairingConfirmation({
      inviter: device.identity.publicKey, joiner: hexToBytes(claimed), inviterNonce: nonce, joinerNonce: frame.nonce,
    });
    resolve({ peer: { key: claimed }, digits });
  }
  return { text, joined, answer };
}

/** Takes up an invite over a connection to the one who made it. */
export async function join(device: Device, { key, commitment, secret, urls, relay }: Invite, stream: PeerStream): Promise<Pairing> {
  const nonce = createPairingNonce();
  const answer = await dialPairing(stream, { endpoint: key }, { secret, joiner: device.key, nonce });
  if (answer.kind !== 'reveal')
    throw new Error(answer.kind === 'refused' ? 'That invite is used up, or not theirs.' : 'The connection dropped. Ask for a new invite.');
  const inviter = hexToBytes(key);
  if (!opensCommitment(inviter, commitment, answer.nonce)) throw new Error('The answer does not match the invite.');
  const { digits } = pairingConfirmation({
    inviter, joiner: device.identity.publicKey, inviterNonce: answer.nonce, joinerNonce: nonce,
  });
  return { peer: { key, urls, relay }, digits };
}
