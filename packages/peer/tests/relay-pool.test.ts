import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { poolDial, poolHomes, relayPoolProblem, type PoolRelay } from '../src/relay-pool.ts';

const URLS = [
  'https://relay-1.localhost',
  'https://relay-2.localhost',
  'https://relay-3.localhost',
  'https://relay-4.localhost',
] as const;
const relay = (n: 1 | 2 | 3 | 4, more: Partial<PoolRelay> = {}): PoolRelay => ({
  url: URLS[n - 1] as string,
  ...more,
});
const POOL = [relay(1), relay(2), relay(3), relay(4)];
const id = (n: number) => n.toString(16).padStart(64, '0');
const IDS = Array.from({ length: 2000 }, (_, n) => id(n));
const ids = fc.integer({ min: 0, max: 0xffffffff }).map(id);

describe('which of several relays a device uses', () => {
  it('gives every device the same answer, whatever order the list is in', () => {
    fc.assert(
      fc.property(ids, fc.shuffledSubarray(POOL, { minLength: 4 }), (device, shuffled) => {
        expect(poolHomes(shuffled, device)).toEqual(poolHomes(POOL, device));
      }),
    );
  });

  it('shares the devices out by weight', () => {
    const count = (pool: readonly PoolRelay[], url: string) =>
      IDS.filter((device) => poolHomes(pool, device)[0] === url).length / IDS.length;
    for (const { url } of POOL) expect(count(POOL, url)).toBeCloseTo(0.25, 1);
    const weighted = [relay(1, { weight: 2 }), relay(2), relay(3)];
    expect(count(weighted, relay(1).url)).toBeCloseTo(0.5, 1);
  });

  it('moves only the devices of a relay that is gone, and to the relay they already had second', () => {
    const without = POOL.slice(1);
    for (const device of IDS) {
      const [first, second] = poolHomes(POOL, device);
      expect(poolHomes(without, device)[0]).toBe(first === relay(1).url ? second : first);
    }
  });

  it('reaches a device on the release before or after, while a relay joins or leaves', () => {
    const before = [relay(1), relay(2), relay(3)];
    const joining = [...before, relay(4, { listen: false })];
    const after = [...before, relay(4)];
    fc.assert(
      fc.property(ids, (device) => {
        for (const [mine, hers] of [
          [before, joining],
          [joining, before],
          [joining, after],
          [after, joining],
          [before, before],
          [after, after],
        ] as const) {
          // Either of the relays she may be listening at is one the dial names.
          for (const home of poolHomes(hers, device))
            expect(poolDial(mine, device)).toContain(home);
        }
        expect(poolHomes(joining, device)).toEqual(poolHomes(before, device));
        expect(poolDial(joining, device).length).toBeLessThanOrEqual(3);
      }),
    );
  });

  it('is the one relay, and nothing else, in a pool of one', () => {
    expect(poolHomes([relay(1)], id(7))).toEqual([relay(1).url]);
    expect(poolDial([relay(1)], id(7))).toEqual([relay(1).url]);
    expect(poolHomes([], id(7))).toEqual([]);
  });

  it('keeps its answer from one release to the next', () => {
    // A change here parts devices on different releases: change LABEL's version and plan the move.
    expect(poolHomes(POOL, id(1))).toMatchInlineSnapshot(`
      [
        "https://relay-3.localhost",
        "https://relay-2.localhost",
      ]
    `);
  });

  /** The vector `packages/peer-relay/src/room.rs` holds too: a full relay ranks as the app does. */
  it('ranks as the relay does', () => {
    const pool = [relay(1), relay(2, { weight: 3 }), relay(3)];
    const firsts = Array.from({ length: 16 }, (_, i) => {
      const endpointId = (i + 1).toString(16).padStart(2, '0').repeat(32);
      return (poolHomes(pool, endpointId)[0] as string)[14];
    });
    expect(firsts.join('')).toBe('2221132223232212');
  });

  it('refuses a list no release should carry', () => {
    expect(relayPoolProblem(POOL)).toBeNull();
    expect(relayPoolProblem([])).toBeNull();
    expect(relayPoolProblem([relay(1), relay(1)])).toMatch(/twice/);
    expect(relayPoolProblem([relay(1, { weight: 0 })])).toMatch(/weight/);
    expect(relayPoolProblem([relay(1, { weight: 1.5 })])).toMatch(/weight/);
    expect(relayPoolProblem([relay(1, { listen: false })])).toMatch(/listen/);
    const two = [relay(1), relay(2, { listen: false }), relay(3, { listen: false })];
    expect(relayPoolProblem(two)).toMatch(/at once/);
    expect(relayPoolProblem([{ url: `${relay(1).url} x` }])).toMatch(/address/);
  });
});
