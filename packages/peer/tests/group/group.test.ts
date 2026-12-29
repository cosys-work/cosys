import { describe, expect, it } from 'vitest';

import { bytesToHex, ed25519 } from '../../src/deps.ts';

const signingPublicKey = ed25519.getPublicKey;
import { framedChannel, FrameError } from '../../src/group/framed.ts';
import { knownFirst } from '../../src/group/known-first.ts';
import { logDigest, logHeld, sendFrom } from '../../src/group/logs.ts';
import { activeEndpoints, foldRoster, signRosterRow } from '../../src/group/roster.ts';
import { stablePoint } from '../../src/group/stable-point.ts';
import type { IrohBiStream } from '../../src/iroh.ts';

/**
 * The network primitive (ADR-35 §12; PLAN M51-18), on its own: a roster that folds the same in any
 * order, the stable point over it, frames over a stream, catching up on a log that arrived in
 * pieces, and dialling known addresses first. The clinic's desks run all of it in their laws.
 */

const seed = new Uint8Array(32).fill(3);
const groupKey = bytesToHex(signingPublicKey(seed));
const endpoint = (n: number) => n.toString(16).padStart(2, '0').repeat(32);

describe('the roster and the stable point', () => {
  const rows = [
    signRosterRow(seed, { id: '01A', kind: 'join', deviceId: 'a', endpointId: endpoint(1), at: '2026-11-07T09:00:00Z', by: null }),
    signRosterRow(seed, { id: '01B', kind: 'join', deviceId: 'b', endpointId: endpoint(2), at: '2026-11-07T09:01:00Z', by: null }),
    signRosterRow(seed, { id: '01C', kind: 'retire', deviceId: 'b', endpointId: endpoint(2), at: '2026-11-07T10:00:00Z', by: 'x' }),
  ];

  it('folds the same whatever order the rows arrived in, and a retired device stays out', () => {
    const once = foldRoster(rows, groupKey);
    expect(foldRoster([...rows].reverse(), groupKey)).toEqual(once);
    expect(activeEndpoints(once)).toEqual([endpoint(1)]);
    expect(foldRoster(rows, '00'.repeat(32))).toEqual([]);
  });

  it('waits for a device never heard, then is the earliest promise', () => {
    const members = foldRoster(rows.slice(0, 2), groupKey);
    expect(stablePoint(members, 'a', 100, new Map()).point).toBeNull();
    expect(stablePoint(members, 'a', 100, new Map([['b', { clock: 40, at: 90 }]])).point).toBe(40);
  });
});

describe('a log that arrived in pieces', () => {
  it('sends from the cursor when the prefix is the same, and the whole log when it is not', () => {
    const mine = ['01', '02', '03', '04'];
    expect(sendFrom(mine, undefined)).toBeNull();
    expect(sendFrom(mine, logHeld(['01', '02']))).toBe('02');
    expect(sendFrom(mine, logHeld(['01', '03']))).toBeNull();
    expect(sendFrom(mine, logHeld(mine))).toBe('nothing');
    expect(sendFrom([], undefined)).toBe('nothing');
    expect(logDigest(['02', '01'])).toBe(logDigest(['01', '02']));
  });
});

function streams(): [IrohBiStream, IrohBiStream] {
  const make = () => {
    const chunks: ArrayBuffer[] = [];
    let done = false;
    const waiting: (() => void)[] = [];
    return {
      push: (chunk: ArrayBuffer) => (chunks.push(chunk), waiting.splice(0).forEach((wake) => wake())),
      finish: () => ((done = true), waiting.splice(0).forEach((wake) => wake())),
      async take(): Promise<ArrayBuffer | undefined> {
        while (chunks.length === 0 && !done) await new Promise<void>((resolve) => waiting.push(resolve));
        return chunks.shift();
      },
    };
  };
  const ab = make();
  const ba = make();
  const side = (out: ReturnType<typeof make>, inn: ReturnType<typeof make>): IrohBiStream =>
    ({
      send: async (data: ArrayBuffer) => out.push(data.slice(0)),
      receive: async () => inn.take(),
      finish: async () => out.finish(),
      close: async () => undefined,
    }) as unknown as IrohBiStream;
  return [side(ab, ba), side(ba, ab)];
}

describe('frames over a stream', () => {
  it('carries each message whole and refuses a kind it was not told of', async () => {
    const [a, b] = streams();
    const left = framedChannel<{ t: string; n?: number }>(a, new Set(['x', 'end']), (m) => m.t === 'end');
    const right = framedChannel<{ t: string; n?: number }>(b, new Set(['x', 'end']), (m) => m.t === 'end');
    await left.send({ t: 'x', n: 1 });
    await left.send({ t: 'end' });
    expect(await right.receive()).toEqual({ t: 'x', n: 1 });
    expect(await right.receive()).toEqual({ t: 'end' });
    expect(await right.receive()).toBeNull();
    const [c, d] = streams();
    await framedChannel<{ t: string }>(c, new Set(['y']), () => true).send({ t: 'y' });
    await expect(framedChannel<{ t: string }>(d, new Set(['z']), () => true).receive()).rejects.toThrow(FrameError);
  });
});

describe('known addresses first', () => {
  it('dials where a peer was known, leaves it quiet when it did not answer there, and uses the relay meanwhile', async () => {
    let now = 0;
    const dial = knownFirst({
      known: async (peer) => (peer === 'desk' ? { endpointId: endpoint(9), addresses: ['192.168.1.20:41234'] } : null),
      relayed: async (peer) => `relay:${peer}`,
      now: () => now,
      quietMs: 1000,
    });
    expect(await dial.target('desk')).toBe(`${endpoint(9)}/192.168.1.20:41234`);
    expect(dial.failed('desk')).toBe(true);
    expect(await dial.target('desk')).toBe('relay:desk');
    expect(dial.failed('desk')).toBe(false);
    now = 1001;
    expect(await dial.target('desk')).toBe(`${endpoint(9)}/192.168.1.20:41234`);
    expect(await dial.target('family')).toBe('relay:family');
  });
});
