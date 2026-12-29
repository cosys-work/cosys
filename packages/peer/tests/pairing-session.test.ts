import { describe, expect, it } from 'vitest';

import { createLoopbackNetwork } from '../src/loopback.ts';
import {
  answerPairing,
  decodeAnswerFrame,
  decodeDialFrame,
  dialPairing,
  encodeAnswerFrame,
  encodeDialFrame,
  secretsEqual,
  type AnswerFrame,
  type DialFrame,
} from '../src/pairing-session.ts';
import { decodePairingMessage, encodePairingMessage, type SessionInvite } from '../src/pairing.ts';
import { decodePayPairingMessage, encodePayPairingMessage } from '../src/pay-pairing.ts';
import vectors from '../src/pairing-session-vectors-v1.json';
import { hexToBytes, sha256, toBase64 } from '../src/deps.ts';

/** ADR-18 §4.6, PLAN M59-2: the invite with a session, its two frames, and the session's halves. */

const hexOf = (byte: string, bytes: number) => byte.repeat(bytes);
const inviter = hexOf('11', 32);
const joiner = hexOf('22', 32);
const endpoint = hexOf('33', 32);
const secret = hexOf('44', 16);
const invite: SessionInvite = {
  kind: 'session_invite',
  peer: inviter,
  name: 'Example Inviter',
  commitment: hexOf('55', 16),
  endpoint,
  secret,
  addresses: ['192.0.2.10:4433', '[2001:db8::1]:4433'],
  relays: ['https://relay.example.localhost/'],
};
const dial: DialFrame = { secret, joiner, nonce: hexOf('66', 16) };
const bytes = (hex: string) =>
  Uint8Array.from(hex.match(/../g)!, (pair) => Number.parseInt(pair, 16));

describe('the invite with a session (kind 5)', () => {
  it('round-trips, with addresses for a QR and without for a paste (call R4)', () => {
    expect(decodePairingMessage(encodePairingMessage(invite))).toEqual(invite);
    const pasted = { ...invite, addresses: [] };
    expect(decodePairingMessage(encodePairingMessage(pasted))).toEqual(pasted);
  });

  it('refuses a truncated string, too many addresses or relays, and an empty one', () => {
    const text = encodePairingMessage(invite);
    expect(decodePairingMessage(text.slice(0, -3))).toBeNull();
    expect(() =>
      encodePairingMessage({ ...invite, addresses: Array(5).fill('192.0.2.1:1') }),
    ).toThrow(RangeError);
    expect(() =>
      encodePairingMessage({ ...invite, relays: Array(4).fill('https://r.localhost/') }),
    ).toThrow(RangeError);
    expect(() => encodePairingMessage({ ...invite, relays: [''] })).toThrow(RangeError);
  });

  it('a reply carries no name, on any carrier, and the invite it answers (P2, R2, the binding)', () => {
    const reply = {
      kind: 'reply',
      peer: joiner,
      nonce: dial.nonce,
      commitment: '77'.repeat(16),
    } as const;
    const decoded = decodePairingMessage(encodePairingMessage(reply));
    expect(decoded).toEqual(reply);
    expect(decoded).not.toHaveProperty('name');
  });

  it('matches the vectors, which scripts/lib/pairing-code.mjs reproduces with Node crypto', () => {
    for (const vector of vectors.invites) {
      expect(encodePairingMessage(vector.message as SessionInvite)).toBe(vector.string);
      expect(decodePairingMessage(vector.string)).toEqual(vector.message);
    }
    for (const vector of vectors.replies) {
      expect(encodePairingMessage({ kind: 'reply', ...vector.message })).toBe(vector.string);
    }
    for (const vector of vectors.frames) {
      const frame = bytes(vector.bytes);
      if (vector.kind === 'dial') expect(decodeDialFrame(frame)).toEqual(vector.frame);
      else expect(decodeAnswerFrame(frame)).toEqual(vector.frame);
    }
  });
});

describe('the two frames', () => {
  it('round-trip, and refuse any other length or first byte', () => {
    expect(decodeDialFrame(encodeDialFrame(dial))).toEqual(dial);
    for (const answer of [
      { kind: 'reveal', nonce: hexOf('77', 16) },
      { kind: 'refused', reason: 'no_invite' },
      { kind: 'refused', reason: 'already_used' },
    ] as AnswerFrame[]) {
      expect(decodeAnswerFrame(encodeAnswerFrame(answer))).toEqual(answer);
    }
    const frame = encodeDialFrame(dial);
    expect(decodeDialFrame(frame.subarray(1))).toBeNull();
    expect(decodeDialFrame(Uint8Array.of(9, ...frame.subarray(1)))).toBeNull();
    expect(decodeAnswerFrame(Uint8Array.of(3, 99))).toBeNull();
  });

  it('compares secrets without stopping at the first difference', () => {
    expect(secretsEqual(secret, secret)).toBe(true);
    expect(secretsEqual(secret, hexOf('45', 16))).toBe(false);
    expect(secretsEqual(secret, secret.slice(2))).toBe(false);
  });
});

describe('the session', () => {
  it('carries the dial and the reveal, one frame each way', async () => {
    const net = createLoopbackNetwork();
    const theirs = net.join(bytes(endpoint));
    const ours = net.join(bytes(hexOf('88', 32)));
    const served = (async () => {
      for await (const stream of theirs.accept()) {
        return answerPairing(stream, async (frame) => {
          expect(frame).toEqual(dial);
          return { kind: 'reveal', nonce: hexOf('77', 16) };
        });
      }
      return null;
    })();
    const outcome = await dialPairing(await ours.connect(bytes(endpoint)), invite, dial);
    expect(outcome).toEqual({ kind: 'reveal', nonce: hexOf('77', 16) });
    expect(await served).toEqual(dial);
  });

  it('sends nothing to an endpoint that is not the invite’s', async () => {
    const net = createLoopbackNetwork();
    const other = hexOf('99', 32);
    const theirs = net.join(bytes(other));
    const ours = net.join(bytes(hexOf('88', 32)));
    let received = 0;
    void (async () => {
      for await (const stream of theirs.accept()) {
        for await (const chunk of stream.receive()) received += chunk.length;
      }
    })();
    const outcome = await dialPairing(await ours.connect(bytes(other)), invite, dial);
    expect(outcome).toEqual({ kind: 'wrong_endpoint' });
    expect(received).toBe(0);
  });

  it('is dropped, and asks nothing, when the session breaks during the dial', async () => {
    // The loopback cuts after the bytes are queued, so the frame arrives whole and the stream
    // then breaks: the inviter must not act on a frame from a session that did not finish.
    const net = createLoopbackNetwork({ cutAfterBytes: 10 });
    const theirs = net.join(bytes(endpoint));
    const ours = net.join(bytes(hexOf('88', 32)));
    let asked = 0;
    void (async () => {
      for await (const stream of theirs.accept()) {
        await answerPairing(stream, async () => {
          asked += 1;
          return { kind: 'reveal', nonce: hexOf('77', 16) };
        });
      }
    })();
    const outcome = await dialPairing(await ours.connect(bytes(endpoint)), invite, dial, 500);
    expect(outcome).toEqual({ kind: 'dropped' });
    expect(asked).toBe(0);
  });
});

describe('a reply from an older app (kind 3)', () => {
  it('is read as an older app’s reply and nothing more, to be refused (the founder’s call, 2026-11-27)', () => {
    const hex = (byte: string, count: number) => byte.repeat(count);
    const encoded = (body: Uint8Array) =>
      `tapp://pair/1/${toBase64(Uint8Array.from([...body, ...sha256(body).subarray(0, 4)]))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '')}`;
    const name = new TextEncoder().encode('Ram');
    for (const tail of [[name.length, ...name], [0]]) {
      const body = Uint8Array.from([3, ...bytes(hex('22', 32)), ...bytes(hex('66', 16)), ...tail]);
      expect(decodePairingMessage(encoded(body))).toEqual({
        kind: 'old_reply',
        peer: hex('22', 32),
      });
    }
    // This build's reply has a byte of its own, 8, with the invite's commitment in place of a name.
    const written = encodePairingMessage({
      kind: 'reply',
      peer: hex('22', 32),
      nonce: hex('66', 16),
      commitment: hex('77', 16),
    });
    const bound = Uint8Array.from([
      8,
      ...hexToBytes(hex('22', 32)),
      ...hexToBytes(hex('66', 16)),
      ...hexToBytes(hex('77', 16)),
    ]);
    expect(written).toBe(encoded(bound));
  });
});

describe('the first byte: a pay message and a pairing message never share one', () => {
  // ADR-28 §10 as amended 2026-12-17 (the founder's call "Move pay to free bytes"): the pay invite
  // moved from 5, which it shared with the session invite, to 9.
  const firstByte = (text: string) => {
    const body = text.slice('tapp://pair/1/'.length).replace(/-/g, '+').replace(/_/g, '/');
    return Uint8Array.from(atob(body), (c) => c.charCodeAt(0))[0];
  };
  const names = ['', 'Aama', 'a'.repeat(48)];
  const payMessages = names.flatMap((name) => [
    encodePayPairingMessage({
      kind: 'pay-invite',
      actor: '22'.repeat(32),
      relationship: '55'.repeat(16),
      commitment: '77'.repeat(16),
      name,
    }),
    encodePayPairingMessage({
      kind: 'pay-reply',
      payer: '22'.repeat(32),
      relationship: '55'.repeat(16),
      nonce: '66'.repeat(16),
      name,
    }),
    encodePayPairingMessage({
      kind: 'pay-reveal',
      relationship: '55'.repeat(16),
      nonce: '66'.repeat(16),
    }),
  ]);
  const pairingMessages = names.flatMap((name) => [
    encodePairingMessage({ kind: 'identity', peer: '22'.repeat(32), name }),
    encodePairingMessage({
      kind: 'invite',
      peer: '22'.repeat(32),
      name,
      commitment: '77'.repeat(16),
    }),
    encodePairingMessage({
      kind: 'reply',
      peer: '22'.repeat(32),
      nonce: '66'.repeat(16),
      commitment: '77'.repeat(16),
    }),
    encodePairingMessage({ kind: 'reveal', nonce: '66'.repeat(16) }),
    encodePairingMessage({
      kind: 'session_invite',
      peer: '22'.repeat(32),
      name,
      commitment: '77'.repeat(16),
      endpoint: '33'.repeat(32),
      secret: '44'.repeat(16),
      addresses: [],
      relays: [],
    }),
  ]);

  it('puts the pay invite under 9 and the session invite under 5', () => {
    expect(firstByte(payMessages[0]!)).toBe(9);
    expect(firstByte(pairingMessages[4]!)).toBe(5);
  });

  it('keeps the two codecs on disjoint first bytes', () => {
    const pay = new Set(payMessages.map(firstByte));
    const pairing = new Set(pairingMessages.map(firstByte));
    expect([...pay].filter((byte) => pairing.has(byte))).toEqual([]);
  });

  it('never reads a pay QR as a pairing QR, nor a pairing QR as a pay QR', () => {
    for (const text of payMessages) {
      expect(decodePayPairingMessage(text)).not.toBeNull();
      expect(decodePairingMessage(text)).toBeNull();
    }
    for (const text of pairingMessages) {
      expect(decodePairingMessage(text)).not.toBeNull();
      expect(decodePayPairingMessage(text)).toBeNull();
    }
  });
});
