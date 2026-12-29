import { describe, expect, it } from 'vitest';

import { relayLine } from '../src/iroh.ts';
import type { OperatorEntry } from '../src/operator-directory.ts';
import { dialRelays, listening } from '../src/relay-order.ts';
import { poolDial, poolHomes, type PoolRelay } from '../src/relay-pool.ts';

/** Several relays of ours, from the choice to the line `bind` takes (ADR-15 §9, 2026-12-28; PLAN M58-14). */
const OURS = 'https://relay-1.localhost';
const others: readonly PoolRelay[] = [
  { url: 'https://relay-2.localhost' },
  { url: 'https://relay-3.localhost' },
];
const all = [OURS, ...others.map((relay) => relay.url)];
const pool: readonly PoolRelay[] = [{ url: OURS }, ...others];
const endpointId = 'ab'.repeat(32);
const homes = poolHomes(pool, endpointId);
const third = all.find((url) => !homes.includes(url)) as string;
const operator = {
  version: 1,
  id: 'np-national',
  name: 'Example operator',
  kind: 'national',
  area: { country: 'NP', subdivision: null },
  contact: 'operations@example.org',
  relay: { url: 'https://relay.np.localhost', certPin: null, deskEndpoint: null },
  mailbox: null,
  models: null,
  issuedAt: '2026-11-01T00:00:00Z',
  expiresAt: '2027-11-01T00:00:00Z',
} as OperatorEntry;

const plain = { ours: OURS, others, endpointId, verified: [], country: null };

describe('several relays of ours', () => {
  it('listens at its first, keeps its second, and dials through the rest', () => {
    expect(listening(plain)).toEqual({
      home: homes[0],
      operators: [],
      dialOnly: [third],
      alsoHome: homes.slice(1),
      pool: { homes, all },
    });
  });

  it('is exactly the one relay it was while the list is empty', () => {
    const one = { home: OURS, operators: [], dialOnly: [] };
    expect(listening({ ...plain, others: [] })).toEqual(one);
    expect(listening({ ...plain, others: undefined })).toEqual(one);
    expect(relayLine(OURS, listening({ ...plain, others: [] }), 'v1.t').line).toBe(
      relayLine(OURS, undefined, 'v1.t').line,
    );
  });

  it('is dialled where its own id puts it', () => {
    const modes = {};
    const dial = { ours: OURS, others, endpointId, verified: [operator], modes };
    expect(dialRelays({ ...dial, hers: undefined })).toEqual(poolDial(pool, endpointId));
    expect(dialRelays({ ...dial, hers: ['np-national'] })).toEqual(['https://relay.np.localhost']);
    expect(dialRelays({ ...dial, hers: ['np-national'], modes: { NP: 'last-resort' } })).toEqual([
      'https://relay.np.localhost',
      ...poolDial(pool, endpointId),
    ]);
  });

  it("shows the build's token to each of ours, and to no operator", () => {
    const own = relayLine(OURS, listening(plain), 'v1.token').line;
    expect(own.match(/v1\.token/g)).toHaveLength(all.length);

    const homed = listening({ ...plain, verified: [operator], country: 'NP' });
    expect(homed.home).toBe('https://relay.np.localhost');
    expect([...homed.dialOnly].sort()).toEqual([...all].sort());
    // With no pass the operator admits, it goes back to its own places among ours.
    const refused = relayLine(OURS, homed, 'v1.token');
    expect(refused.listening).toMatchObject({
      downgraded: true,
      home: homes[0],
      alsoHome: homes.slice(1),
      dialOnly: [third],
      operators: [],
    });
    expect(refused.line).not.toContain('relay.np.localhost');
    expect(refused.line.match(/v1\.token/g)).toHaveLength(all.length);
  });

  it('keeps both its places behind an operator where ours is the last resort', () => {
    const homed = listening({
      ...plain,
      verified: [operator],
      country: 'NP',
      modes: { NP: 'last-resort' },
    });
    expect(homed.alsoHome).toEqual(homes);
    expect(homed.dialOnly).toEqual([third]);
  });
});
