/**
 * Rows that prove who wrote them. Say what kinds your app has in `defineRows`; every row is then
 * signed as it is written and checked as it arrives, so it can be believed whoever passes it on. It also
 * names its author's row before it, so when somebody holds one back, the next one shows it.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { bytesToHex, generateSigningKey, hexToBytes, sign, signingPublicKey, verifySignature } from '@cosys/crypto';
import { fromBase64, toBase64 } from '@cosys/crypto/base64';
import { ulid } from '@cosys/crypto/ulid';
import { identityFromSeed, type DeviceIdentity, type SyncEntry } from '@cosys/peer';
import { registerKinds } from '@cosys/record/kinds';
import { signedRowMessage } from '@cosys/record/signed';
import { isoWithOffset } from '@cosys/record/time';
import { nextRowTime } from '@cosys/record/timeline';
import { z } from 'zod';

import { openStore, type Store } from './store.ts';

export interface Device {
  /** The public key in hex. It is the device's id, and names the author of its rows. */
  readonly key: string;
  readonly seed: Uint8Array;
  readonly identity: DeviceIdentity;
  readonly store: Store;
}

/**
 * Opens the device kept in `folder`, making one the first time. The seed is the device: whoever has
 * the file can write as this person. On a phone or a desktop app, keep it in the system's keychain.
 */
export function openDevice(folder: string): Device {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, 'seed');
  if (!existsSync(file)) writeFileSync(file, bytesToHex(generateSigningKey()), { mode: 0o600, flag: 'wx' });
  chmodSync(file, 0o600);
  const seed = hexToBytes(readFileSync(file, 'utf8').trim());
  const key = bytesToHex(signingPublicKey(seed));
  return { key, seed, identity: identityFromSeed(key, seed), store: openStore(folder) };
}

export interface Kind {
  readonly body: z.ZodType;
  /** False for a row that must never leave the device it was written on. */
  readonly travels: boolean;
}
export interface Written<Body> {
  readonly id: string;
  /** The author's key. */
  readonly by: string;
  readonly at: string;
  readonly body: Body;
}
export interface WriteOptions {
  /** The row this one replaces. Only its own author can replace a row. */
  readonly replaces?: string;
  readonly clock?: number;
}

const kindsKnown = new Map<string, { app: string; kind: Kind }>();
const signedBytes = (app: string, row: SyncEntry, prev: string | null | undefined, body: unknown): Uint8Array =>
  signedRowMessage(`${app}/1`, row, [row.supersedesId, row.targetId, prev ?? null, body]);

function append(
  device: Device, kind: string, input: unknown,
  { replaces, takesBack, clock = Date.now() }: WriteOptions & { takesBack?: string } = {},
): SyncEntry {
  const known = kindsKnown.get(kind);
  if (!known) throw new Error(`no kind called ${kind}`);
  const body = known.kind.body.parse(input);
  const old = replaces ?? takesBack;
  if (old !== undefined && device.store.get(old)?.deviceId !== device.key)
    throw new Error('only the author of a row can replace it or take it back');
  // Ids only move forward, even when the clock steps back: a peer asks for the rows after the last
  // id it holds, so a row with an earlier one would never be sent.
  return device.store.append(device.key, ({ own, others, travelled }) => {
    // A row that stays here leaves no trace in the ones that travel.
    const prev = known.kind.travels ? travelled : undefined;
    const now = isoWithOffset();
    const row: SyncEntry = {
      id: ulid(nextRowTime({ now: clock, own, others })),
      kind, occurredAt: now, recordedAt: now, deviceId: device.key, source: 'manual',
      supersedesId: replaces ?? null, targetId: takesBack ?? null, payload: '',
      glucoseMgdl: null, aiModelId: null, aiSuggestion: null, // columns the first app needed
    };
    const signature = toBase64(sign(signedBytes(known.app, row, prev, body), device.seed));
    return { ...row, payload: JSON.stringify({ body, prev, signature }) };
  });
}

/** Whether a row makes sense and its named author signed it. Asked of every row that arrives. */
export function isGenuine(row: SyncEntry): boolean {
  const known = kindsKnown.get(row.kind);
  if (!known) return false;
  try {
    const { body, prev, signature } = JSON.parse(row.payload);
    const follows = known.kind.travels ? prev === null || (typeof prev === 'string' && prev < row.id) : prev === undefined;
    return (
      follows &&
      known.kind.body.safeParse(body).success &&
      verifySignature(fromBase64(signature), signedBytes(known.app, row, prev, body), hexToBytes(row.deviceId))
    );
  } catch {
    return false;
  }
}

/** Declares an app's kinds of row, each named `app:something`, and gives the way to use them. */
export function defineRows<const K extends Record<string, Kind>>(app: string, kinds: K) {
  type Name = keyof K & string;
  type Body<N extends Name> = z.output<K[N]['body']>;
  for (const [name, kind] of Object.entries(kinds)) kindsKnown.set(name, { app, kind });
  registerKinds(app, Object.fromEntries(Object.entries(kinds).map(([name, { travels }]) => [name, { travels }])));
  const read = <N extends Name>(row: SyncEntry): Written<Body<N>> => ({
    id: row.id, by: row.deviceId, at: row.occurredAt, body: JSON.parse(row.payload).body,
  });
  return {
    write: <N extends Name>(device: Device, kind: N, body: z.input<K[N]['body']>, options?: WriteOptions): Written<Body<N>> =>
      read(append(device, kind, body, options)),
    /** What stands now: nothing that its own author has since replaced or taken back. */
    current: <N extends Name>(device: Device, kind: N): Written<Body<N>>[] => device.store.current(kind).map(read<N>),
  };
}

/** Takes back one of this device's own rows. It is hidden everywhere the retraction reaches. */
export const retract = (device: Device, id: string): void => void append(device, 'cosy:retract', {}, { takesBack: id });

/** How to reach a device. Given only to the people it pairs with, and never passed on. */
export const cards = defineRows('cosy', {
  'cosy:retract': { travels: true, body: z.object({}) },
  'cosy:card': {
    travels: false,
    body: z.object({
      name: z.string().min(1).max(60),
      host: z.string().max(253),
      port: z.int().min(1).max(65535),
      /** Where mail for this device is left while it is off, and the key it is sealed to. */
      mailbox: z.url({ protocol: /^https?$/ }).nullable(),
      mailboxKey: z.string(),
      certificate: z.string(),
    }),
  },
});
export type Card = ReturnType<typeof cards.current<'cosy:card'>>[number]['body'];
