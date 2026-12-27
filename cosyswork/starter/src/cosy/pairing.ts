/**
 * Two people pair by passing an invite, then comparing a number. The number is what protects them:
 * somebody in the middle of the connection cannot make both screens show the same one.
 */
import { bytesToHex, hexToBytes } from '@cosys/crypto';
import {
  answerPairing, createGrant, createPairingNonce, createPairingSecret, createRevocation, dialPairing,
  opensCommitment, pairingCommitment, pairingConfirmation, resolveGrantState, secretsEqual,
} from '@cosys/peer';
import { nextRowTime } from '@cosys/record/timeline';
import { z } from 'zod';

import { connect, listen } from './net.ts';
import type { Device } from './rows.ts';

/** Shows the number and says whether the other person has the same one. */
export type Compare = (digits: string) => Promise<boolean>;

const hex = (bytes: number) => z.string().regex(new RegExp(`^[0-9a-f]{${bytes * 2}}$`));
const inviteSchema = z.object({
  key: hex(32), commitment: z.string(), secret: hex(16),
  host: z.string(), port: z.int(), pairPort: z.int(),
});
const encode = (invite: z.infer<typeof inviteSchema>) =>
  Buffer.from(JSON.stringify(invite)).toString('base64url');

const now = (device: Device): number => {
  const own = device.store.sharing(device.key).at(-1)?.id ?? null;
  return nextRowTime({ now: Date.now(), own, others: null });
};
export const sharesWith = (device: Device, peer: string) =>
  resolveGrantState(device.store.sharing(device.key), peer, true);

function accept(device: Device, peer: { key: string; host?: string; port?: number }): void {
  device.store.append(device.key, () =>
    createGrant(device.identity, { peer: peer.key, view: 'full', attachments: true }, now(device)));
  device.store.savePeer({ ...peer, stopped: false });
}

/** Stops sharing with someone. They keep what they already have. */
export function stopSharing(device: Device, peer: string): void {
  device.store.append(device.key, () =>
    createRevocation(device.identity, { mode: 'stop_sending', peer, scope: { deviceIds: [device.key] } }, now(device)));
  device.store.savePeer({ key: peer, stopped: true });
}

/** Makes an invite for one person and waits for them. `paired` gives their key, or null. */
export async function invite(device: Device, at: { host: string; port: number }, compare: Compare, waitMs = 5 * 60_000) {
  const nonce = createPairingNonce();
  const secret = createPairingSecret();
  const { promise: joined, resolve } = Promise.withResolvers<{ key: string; nonce: string } | null>();
  let joiner: string | null = null;
  const listener = await listen(device.key, 0, async (stream, purpose) => {
    if (purpose !== 'pair') return stream.close();
    const claimed = bytesToHex(stream.remoteKey);
    let taken = false;
    const frame = await answerPairing(stream, async (dial) => {
      if (!secretsEqual(dial.secret, secret) || dial.joiner !== claimed || claimed === device.key)
        return { kind: 'refused', reason: 'no_invite' };
      if (joiner !== null) return { kind: 'refused', reason: 'already_used' };
      joiner = dial.joiner;
      taken = true;
      return { kind: 'reveal', nonce };
    });
    if (taken) resolve(frame && { key: frame.joiner, nonce: frame.nonce });
  });
  const timer = setTimeout(() => resolve(null), waitMs);
  const paired = joined
    .then(async (found) => {
      if (!found) return null;
      const { digits } = pairingConfirmation({
        inviter: device.identity.publicKey, joiner: hexToBytes(found.key), inviterNonce: nonce, joinerNonce: found.nonce,
      });
      if (!(await compare(digits))) return null;
      accept(device, { key: found.key });
      return found.key;
    })
    .finally(() => {
      clearTimeout(timer);
      return listener.close();
    });
  const commitment = pairingCommitment(device.identity.publicKey, nonce);
  return { text: encode({ key: device.key, commitment, secret, ...at, pairPort: listener.port }), paired };
}

/** Accepts an invite. Gives the inviter's key, or null if the numbers differed. */
export async function join(device: Device, text: string, compare: Compare): Promise<string | null> {
  let read;
  try {
    read = inviteSchema.parse(JSON.parse(Buffer.from(text.trim(), 'base64url').toString()));
  } catch {
    throw new Error('that is not a whole invite');
  }
  const { key, commitment, secret, host, port, pairPort } = read;
  const nonce = createPairingNonce();
  const stream = await connect(device.key, { host, port: pairPort }, 'pair');
  const answer = await dialPairing(stream, { endpoint: key }, { secret, joiner: device.key, nonce });
  if (answer.kind !== 'reveal')
    throw new Error(answer.kind === 'refused' ? 'that invite is used up or not theirs' : 'the connection dropped; ask for a new invite');
  const inviter = hexToBytes(key);
  if (!opensCommitment(inviter, commitment, answer.nonce)) throw new Error('the answer does not match the invite');
  const { digits } = pairingConfirmation({
    inviter, joiner: device.identity.publicKey, inviterNonce: answer.nonce, joinerNonce: nonce,
  });
  if (!(await compare(digits))) return null;
  accept(device, { key, host, port });
  return key;
}
