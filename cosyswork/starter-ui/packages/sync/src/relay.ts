/**
 * What a device and a relay say to each other. The relay lets two devices meet when neither can reach the
 * other, and keeps sealed letters for one that is off. It can read neither. `apps/relay` is the other side.
 *
 * It opens with a number it has not used before. A device signs that, so nobody else can wait or collect
 * mail in its name, and an old request cannot be sent again.
 */
import type { Wire } from '@app/contract';
import { hexToBytes, sign, verifySignature } from '@cosys/crypto';
import { fromBase64, toBase64 } from '@cosys/crypto/base64';
import { sha256Bytes } from '@cosys/crypto/hash';
import { z } from 'zod';

import type { Author } from './rows.ts';
import { within } from './stream.ts';

const key = z.string().regex(/^[0-9a-f]{64}$/);
export const requestSchema = z.discriminatedUnion('do', [
  z.object({ do: z.literal('wait'), key, signature: z.string() }),
  z.object({ do: z.literal('collect'), key, signature: z.string() }),
  z.object({ do: z.literal('leave'), key, to: key, digest: z.string(), signature: z.string() }),
  z.object({ do: z.literal('meet'), to: key }),
]);
export type Request = z.infer<typeof requestSchema>;
type Signed = Exclude<Request, { do: 'meet' }>;

const claim = (nonce: string, request: Omit<Signed, 'signature'> & { to?: string; digest?: string }) =>
  new TextEncoder().encode(['cosy-relay/1', nonce, request.do, request.key, request.to ?? '', request.digest ?? ''].join('\n'));
export const digest = (letter: Uint8Array): string => toBase64(sha256Bytes(letter));
export function isSigned(nonce: string, request: Signed): boolean {
  try {
    return verifySignature(fromBase64(request.signature), claim(nonce, request), hexToBytes(request.key));
  } catch {
    return false;
  }
}

/** The relay says something at least this often to a device that waits, so silence means it is gone. */
export const STILL_HERE_MS = 25_000;

type Open = (url: string) => Promise<Wire>;
async function hear(wire: Wire, ms = 10_000): Promise<Record<string, unknown>> {
  const message = await within(ms, wire.next(), 'the relay went quiet');
  if (typeof message !== 'string') throw new Error('the relay hung up');
  const said = JSON.parse(message) as Record<string, unknown>;
  if (typeof said.no === 'string') throw new Error(said.no);
  return said;
}
async function ask(open: Open, url: string, make: (nonce: string) => Request) {
  const wire = await within(10_000, open(url), 'the relay did not answer');
  try {
    const { nonce } = await hear(wire);
    await wire.send(JSON.stringify(make(String(nonce))));
    return wire;
  } catch (error) {
    wire.close();
    throw error;
  }
}
const signedBy = (author: Author, request: { do: 'wait' | 'collect' } | { do: 'leave'; to: string; digest: string }) => (nonce: string) => {
  const named = { ...request, key: author.key };
  return { ...named, signature: toBase64(sign(claim(nonce, named), author.seed)) } as Request;
};

/** Waits at the relay until someone asks for this device, and gives the connection to them. */
export async function waitAt(open: Open, url: string, author: Author, ready: (wire: Wire) => void): Promise<Wire> {
  const wire = await ask(open, url, signedBy(author, { do: 'wait' }));
  try {
    for (;;) {
      const said = await hear(wire, 2 * STILL_HERE_MS + 5_000);
      if (said.met) return wire;
      if (said.waiting) ready(wire);
    }
  } catch (error) {
    wire.close();
    throw error;
  }
}
/** Meets a device that waits at the relay. */
export async function meetAt(open: Open, url: string, to: string): Promise<Wire> {
  const wire = await ask(open, url, () => ({ do: 'meet', to }));
  try {
    await hear(wire);
    return wire;
  } catch (error) {
    wire.close();
    throw error;
  }
}
/** Leaves a sealed letter. It replaces the last one from the same device, so each must cover everything. */
export async function leaveAt(open: Open, url: string, author: Author, to: string, letter: Uint8Array): Promise<void> {
  const wire = await ask(open, url, signedBy(author, { do: 'leave', to, digest: digest(letter) }));
  try {
    await hear(wire);
    await wire.send(letter);
    await hear(wire, 60_000);
  } finally {
    wire.close();
  }
}
/** Hands over each letter waiting for this device. One is thrown away once `take` is done with it. */
export async function collectAt(open: Open, url: string, author: Author, take: (letter: Uint8Array) => Promise<void>): Promise<void> {
  const wire = await ask(open, url, signedBy(author, { do: 'collect' }));
  try {
    for (;;) {
      const { letter } = await hear(wire);
      if (letter === undefined) return;
      const bytes = await within(60_000, wire.next(), 'the relay went quiet');
      if (!(bytes instanceof Uint8Array)) throw new Error('the relay hung up');
      await take(bytes);
      await wire.send(JSON.stringify({ done: letter }));
    }
  } finally {
    wire.close();
  }
}
