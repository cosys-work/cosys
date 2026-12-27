import { bytesToHex } from './deps.ts';
import type { PeerStream } from './transport.ts';
import { PAIRING_NONCE_BYTES, PAIRING_SECRET_BYTES } from './pairing.ts';

/**
 * The live session that carries a pairing's reply and reveal (ADR-18 §4.6; PLAN M59-2).
 *
 * The invite with a session (`pairing.ts`, kind 5) names the inviter's endpoint and a one-time
 * secret. The joiner dials that endpoint and sends one frame, the inviter answers with one, and
 * the session ends. **The bytes inside are §4.5's**: the reply is the joiner's key and nonce, the
 * reveal is the inviter's nonce, and `pair-commit/v2` and `pair-confirm/v2` are unchanged. Only the
 * carrier is new, so the state each phone holds is the same `pairingStep` state as the three
 * pasted messages: one held invite, its nonce spent once across both carriers (M59-1 finding 4).
 *
 * This file is the wire and nothing else: two frames, read and written over any ordered duplex.
 * It holds no state; `@tapp/core-sharing`'s `pairing.ts` decides what a frame leads to.
 *
 * ## The frames
 *
 * - **dial** (joiner → inviter): `0x01`, the invite's secret (16), the joiner's identity key (32),
 *   the joiner's nonce (16). No name (call P2, R2).
 * - **reveal** (inviter → joiner): `0x02`, the inviter's nonce (16).
 * - **refusal** (inviter → joiner): `0x03`, one reason byte. The joiner shows each as an
 *   unmistakable error, never a screen with a number on it (M59-1 condition 2).
 *
 * A frame of any other length or first byte is refused, and so is a second frame on one session.
 */

const DIAL = 0x01;
const REVEAL = 0x02;
const REFUSAL = 0x03;

/** The dial frame's length: kind, secret, key, nonce. */
export const DIAL_FRAME_BYTES = 1 + PAIRING_SECRET_BYTES + 32 + PAIRING_NONCE_BYTES;

/** Why an inviter refused a dial, as the refusal frame's byte. */
export const SESSION_REFUSALS = {
  /** The secret does not match this phone's invite, or there is no invite. */
  no_invite: 1,
  /** The secret was spent by another joiner, so the pending pairing was cancelled (call R3). */
  already_used: 2,
} as const;

export type SessionRefusal = keyof typeof SESSION_REFUSALS;

/** What a joiner sends when it dials. */
export interface DialFrame {
  readonly secret: string;
  readonly joiner: string;
  readonly nonce: string;
}

/** What an inviter answers. */
export type AnswerFrame =
  | { readonly kind: 'reveal'; readonly nonce: string }
  | { readonly kind: 'refused'; readonly reason: SessionRefusal };

export function encodeDialFrame(frame: DialFrame): Uint8Array {
  return concat([
    Uint8Array.of(DIAL),
    hex(frame.secret, PAIRING_SECRET_BYTES, 'a pairing secret'),
    hex(frame.joiner, 32, 'an identity key'),
    hex(frame.nonce, PAIRING_NONCE_BYTES, 'a pairing nonce'),
  ]);
}

export function decodeDialFrame(bytes: Uint8Array): DialFrame | null {
  if (bytes.length !== DIAL_FRAME_BYTES || bytes[0] !== DIAL) return null;
  let at = 1;
  const take = (length: number) => bytesToHex(bytes.subarray(at, (at += length)));
  return { secret: take(PAIRING_SECRET_BYTES), joiner: take(32), nonce: take(PAIRING_NONCE_BYTES) };
}

export function encodeAnswerFrame(frame: AnswerFrame): Uint8Array {
  if (frame.kind === 'reveal') {
    return concat([
      Uint8Array.of(REVEAL),
      hex(frame.nonce, PAIRING_NONCE_BYTES, 'a pairing nonce'),
    ]);
  }
  return Uint8Array.of(REFUSAL, SESSION_REFUSALS[frame.reason]);
}

export function decodeAnswerFrame(bytes: Uint8Array): AnswerFrame | null {
  if (bytes.length === 1 + PAIRING_NONCE_BYTES && bytes[0] === REVEAL) {
    return { kind: 'reveal', nonce: bytesToHex(bytes.subarray(1)) };
  }
  if (bytes.length === 2 && bytes[0] === REFUSAL) {
    const reason = (Object.keys(SESSION_REFUSALS) as SessionRefusal[]).find(
      (key) => SESSION_REFUSALS[key] === bytes[1],
    );
    return reason === undefined ? null : { kind: 'refused', reason };
  }
  return null;
}

/** Whether two secrets are equal, in time that does not depend on where they differ. */
export function secretsEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1)
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return difference === 0;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function hex(value: string, length: number, what: string): Uint8Array {
  if (!new RegExp(`^[0-9a-f]{${length * 2}}$`).test(value)) {
    throw new TypeError(`${what} is ${length} bytes as lowercase hex`);
  }
  const out = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) {
    out[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return out;
}

/** The most a pairing frame can be, so a dialler cannot make the inviter buffer more. */
const MAX_FRAME_BYTES = DIAL_FRAME_BYTES;

/**
 * Reads the one frame the other side sends and finishes with, or null when the stream breaks, runs
 * past `MAX_FRAME_BYTES`, or takes longer than `timeoutMs`.
 */
async function readFrame(stream: PeerStream, timeoutMs: number): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reading = (async () => {
    for await (const chunk of stream.receive()) {
      length += chunk.length;
      if (length > MAX_FRAME_BYTES) return null;
      chunks.push(chunk);
    }
    return concat(chunks);
  })().catch(() => null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    return await Promise.race([reading, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** What the joiner's dial came to. */
export type DialOutcome =
  | AnswerFrame
  /** The endpoint that answered is not the invite's: nothing was sent to it (M59-2). */
  | { readonly kind: 'wrong_endpoint' }
  /** The session broke or went quiet before an answer: the three messages are the fallback. */
  | { readonly kind: 'dropped' };

/**
 * The joiner's half: checks that the endpoint iroh authenticated is the one the invite named, and
 * only then sends the dial frame, since the frame carries the secret; then reads the answer.
 * `stream.remoteKey` is the endpoint id the carrier authenticated.
 */
export async function dialPairing(
  stream: PeerStream,
  invite: { readonly endpoint: string },
  frame: DialFrame,
  timeoutMs = 10_000,
): Promise<DialOutcome> {
  try {
    if (!secretsEqual(bytesToHex(stream.remoteKey), invite.endpoint))
      return { kind: 'wrong_endpoint' };
    await stream.send(encodeDialFrame(frame));
    await stream.finish();
    const bytes = await readFrame(stream, timeoutMs);
    const answer = bytes === null ? null : decodeAnswerFrame(bytes);
    return answer ?? { kind: 'dropped' };
  } catch {
    return { kind: 'dropped' };
  } finally {
    await stream.close().catch(() => undefined);
  }
}

/**
 * The inviter's half, for one accepted session: reads one dial frame, asks `decide` (the held
 * invite's step, in `@tapp/core-sharing`), and sends its answer. A malformed or late frame gets no
 * answer and spends nothing. Resolves to the frame it read, or null.
 */
export async function answerPairing(
  stream: PeerStream,
  decide: (frame: DialFrame) => Promise<AnswerFrame>,
  timeoutMs = 10_000,
): Promise<DialFrame | null> {
  try {
    const bytes = await readFrame(stream, timeoutMs);
    const frame = bytes === null ? null : decodeDialFrame(bytes);
    if (frame === null) return null;
    await stream.send(encodeAnswerFrame(await decide(frame)));
    await stream.finish();
    return frame;
  } catch {
    return null;
  } finally {
    await stream.close().catch(() => undefined);
  }
}
