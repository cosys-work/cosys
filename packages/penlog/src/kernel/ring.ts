/**
 * The key of a mailbox, for devices that each have a key of their own. No device is told a secret by hand: one
 * that belongs makes a random key for the mailbox and leaves it there in a **hand-over**, closed to each device that belongs.
 * Once a device is out, the next to sync makes another key and hands it to the rest, and everything from then on is
 * sealed under that one. So a lost phone still opens what it could open, and nothing newer.
 *
 * A hand-over never changes and is never removed. Its keeper sees how many devices it is for and not which. Anyone may
 * leave one, so what a device seals with is only ever a key that somebody who belongs handed on, and that nobody who is
 * out was given.
 *
 * `ring.rs` in the crate writes the same bytes, and `vectors/ring.json` holds both to it.
 *
 * @module
 */

import {
  bytesToHex,
  hexToBytes,
  hkdfSha256,
  KEY_BYTES,
  NONCE_BYTES,
  randomBytes,
  seal,
  sha256Hex,
  sign,
  signingPublicKey,
  tryOpen,
  verifySignature,
  x25519FromEd25519Public,
  x25519FromEd25519Secret,
  x25519PublicKey,
  x25519SharedSecret,
} from '@cosys/crypto';

import type { Groups } from './members.ts';
import type { StolenKeys } from './stolen.ts';

/** One of a person's devices, and who else belongs. */
export interface Device {
  /** The 32-byte Ed25519 secret key that it signs its records with. */
  readonly secret: Uint8Array;
  /** The keys of all devices that belong now, or `null` while that is not known here. `devicesOf` answers it from a group. */
  members(): ReadonlySet<string> | null;
}

/** Who belongs to a group now, less those whose key was reported stolen. `null` while the group is not known here. */
export const devicesOf =
  (groups: Groups, group: string, stolen?: StolenKeys): Device['members'] =>
  () => {
    const now = groups.now(group);
    return now && new Set([...now.members].filter((key) => !stolen?.has(key)));
  };

/** What the name of a hand-over begins with. */
const HAND_OVER = 'r-';
const LABEL = new TextEncoder().encode('penlog-ring/1');
/** Each thing that is sealed here has a key of its own, so its nonce need not differ. */
const NONCE = new Uint8Array(NONCE_BYTES);
const TAG = 16;
const SIGNATURE = 64;
const MOST = 0xffff;

export const isHandOver = (name: string): boolean => /^r-[0-9a-f]{64}$/.test(name);

const concat = (...parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of parts) {
    out.set(x, at);
    at += x.length;
  }
  return out;
};
const count = (n: number): Uint8Array => {
  if (n > MOST) throw new Error('a mailbox has too many keys or devices');
  return new Uint8Array([n >> 8, n & 0xff]);
};
const wrapKey = (shared: Uint8Array, from: Uint8Array, to: Uint8Array): Uint8Array =>
  hkdfSha256(shared, undefined, concat(LABEL, from, to), KEY_BYTES);

/** What a hand-over says, in hex. */
export interface HandOver {
  readonly by: string;
  readonly to: readonly string[];
  /** The first is the one to seal with. The others only open what was left before. */
  readonly keys: readonly string[];
}

/** The bytes of a hand-over. `once` is 64 random bytes, never used again. */
export function writeHandOver(
  secret: Uint8Array,
  to: readonly string[],
  keys: readonly string[],
  once: Uint8Array,
): Uint8Array {
  const said = concat(
    signingPublicKey(secret),
    count(to.length),
    ...to.map(hexToBytes),
    count(keys.length),
    ...keys.map(hexToBytes),
  );
  const [mine, whole] = [once.slice(0, 32), once.slice(32, 64)];
  const from = x25519PublicKey(mine);
  const wraps = to.flatMap((member) => {
    try {
      const other = x25519FromEd25519Public(hexToBytes(member));
      const key = wrapKey(x25519SharedSecret(mine, other), from, other);
      return [seal(key, NONCE, whole, LABEL)];
    } catch {
      return []; // No device has such a key, so nobody could open it.
    }
  });
  const body = seal(whole, NONCE, concat(sign(concat(LABEL, said), secret), said), LABEL);
  return concat(from, count(wraps.length), ...wraps, body);
}

/** What a hand-over says to the device with this key, or `null` when it is not for it or says nothing that was signed. */
export function readHandOver(secret: Uint8Array, bytes: Uint8Array): HandOver | null {
  const size = KEY_BYTES + TAG;
  const wraps = ((bytes[32] ?? 0) << 8) | (bytes[33] ?? 0);
  const end = 34 + wraps * size;
  if (bytes.length < end) return null;
  const from = bytes.slice(0, 32);
  const mine = x25519FromEd25519Secret(secret);
  let key: Uint8Array;
  try {
    key = wrapKey(x25519SharedSecret(mine, from), from, x25519PublicKey(mine));
  } catch {
    return null;
  }
  for (let at = 34; at < end; at += size) {
    const whole = tryOpen(key, NONCE, bytes.slice(at, at + size), LABEL);
    if (!whole) continue;
    const body = whole.length === KEY_BYTES && tryOpen(whole, NONCE, bytes.slice(end), LABEL);
    return body ? saidIn(body) : null;
  }
  return null;
}

function saidIn(body: Uint8Array): HandOver | null {
  const said = body.slice(SIGNATURE);
  const by = said.slice(0, 32);
  let at = 32;
  const list = (): string[] | null => {
    const n = ((said[at] ?? 0) << 8) | (said[at + 1] ?? 0);
    at += 2;
    if (said.length < at + n * 32) return null;
    return Array.from({ length: n }, () => bytesToHex(said.slice(at, (at += 32))));
  };
  const to = list();
  const keys = to && list();
  if (!to || !keys || keys.length === 0 || at !== said.length) return null;
  return verifySignature(body.slice(0, SIGNATURE), concat(LABEL, said), by)
    ? { by: bytesToHex(by), to, keys }
    : null;
}

/** The hand-overs that a device has opened, and the keys they gave it. */
export class Ring {
  readonly me: string;
  private readonly read = new Map<string, HandOver | null>();

  constructor(private readonly device: Device) {
    this.me = bytesToHex(signingPublicKey(device.secret));
  }

  has(name: string): boolean {
    return this.read.has(name);
  }
  learn(name: string, bytes: Uint8Array): void {
    const good = name === `${HAND_OVER}${sha256Hex(bytes)}`;
    this.read.set(name, good ? readHandOver(this.device.secret, bytes) : null);
  }
  names(): string[] {
    return [...this.read.keys()].sort();
  }
  /** Every key that was handed to this device, in hex. */
  keys(): string[] {
    return [...new Set(this.opened().flatMap((x) => x.keys))].sort();
  }
  private opened(): HandOver[] {
    return [...this.read.values()].filter((x) => x !== null);
  }

  /** Who belongs now, in order, or what to say of this device when it may leave nothing. */
  standing(): readonly string[] | 'waits' | 'out' {
    const now = this.device.members();
    if (!now) return 'waits';
    return now.has(this.me) ? [...now].sort() : 'out';
  }

  /**
   * The key to seal with from now on, and the hand-over to leave first when some device that belongs still lacks it,
   * or one of the older keys.
   */
  toUse(members: readonly string[]): {
    readonly key: string;
    readonly handOver: { readonly name: string; readonly bytes: Uint8Array } | null;
  } {
    const opened = this.opened();
    const belong = new Set(members);
    const older = new Set(opened.flatMap((x) => x.keys.slice(1)));
    // One that somebody who is out made, or was given by whoever did not know it yet.
    const spread = new Set(
      opened.filter((x) => ![x.by, ...x.to].every((who) => belong.has(who))).flatMap((x) => x.keys),
    );
    const good = opened
      .filter((x) => belong.has(x.by))
      .map((x) => x.keys[0] as string)
      .filter((key) => !older.has(key) && !spread.has(key));
    const held = this.keys();
    const key = good.sort()[0];
    const has = (member: string): Set<string> =>
      new Set(opened.filter((x) => x.to.includes(member)).flatMap((x) => x.keys));
    if (key !== undefined && members.every((m) => held.every((k) => has(m).has(k))))
      return { key, handOver: null };
    const use = key ?? bytesToHex(randomBytes(KEY_BYTES));
    const keys = [use, ...held.filter((k) => k !== use)];
    const bytes = writeHandOver(this.device.secret, members, keys, randomBytes(64));
    return { key: use, handOver: { name: `${HAND_OVER}${sha256Hex(bytes)}`, bytes } };
  }
}
