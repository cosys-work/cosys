import { describe, expect, it } from 'vitest';

import { FULL_VIEW, nextRowTime, ulid } from '../src/deps.ts';
import { identityFromSeed } from '../src/identity.ts';
import { createLoopbackNetwork } from '../src/loopback.ts';
import type { SyncEntry } from '../src/messages.ts';
import {
  admitAny,
  admitDevices,
  runSession,
  type SessionOptions,
  type SyncResult,
} from '../src/session.ts';
import { createMemoryStore } from '../src/store.ts';
import type { PeerStream } from '../src/transport.ts';

const asha = identityFromSeed('asha-phone', new Uint8Array(32).fill(1));
const bina = identityFromSeed('bina-phone', new Uint8Array(32).fill(2));
const T = 1_700_000_000_000;

function reading(time: number, deviceId: string): SyncEntry {
  const at = new Date(time).toISOString();
  return {
    id: ulid(time),
    kind: 'glucose',
    occurredAt: at,
    recordedAt: at,
    deviceId,
    source: 'manual',
    supersedesId: null,
    targetId: null,
    payload: JSON.stringify({ mgdl: 100 }),
    glucoseMgdl: 100,
    aiModelId: null,
    aiSuggestion: null,
  };
}

/** One session between Asha, who dials, and Bina. */
async function sync(
  ashas: Partial<SessionOptions>,
  binas: Partial<SessionOptions>,
): Promise<readonly [SyncResult, SyncResult]> {
  const network = createLoopbackNetwork();
  const dialler = network.join(asha.publicKey);
  const incoming = network.join(bina.publicKey).accept()[Symbol.asyncIterator]();
  const dialled = await dialler.connect(bina.publicKey);
  const answered = (await incoming.next()).value as PeerStream;
  const shared = { view: FULL_VIEW, authors: true, admit: admitAny, store: createMemoryStore() };
  return Promise.all([
    runSession(dialled, { ...shared, identity: asha, isInitiator: true, ...ashas }),
    runSession(answered, { ...shared, identity: bina, isInitiator: false, ...binas }),
  ]);
}

describe('whose rows a session takes', () => {
  it('will not start without `admit`', async () => {
    await expect(sync({}, { admit: undefined as never })).rejects.toThrow('needs `admit`');
  });

  it('`admitDevices` takes the devices it names and refuses every other', async () => {
    const store = createMemoryStore();
    const real = reading(T, asha.deviceId);
    const asBina = reading(T, bina.deviceId);
    const asAThird = reading(T, 'chandra-phone');
    const [, atBina] = await sync(
      { store: createMemoryStore([real, asBina, asAThird]) },
      { store, admit: admitDevices([asha.deviceId]) },
    );
    expect(atBina.received).toMatchObject({ inserted: 1, rejected: 2 });
    expect([...store.rows.keys()]).toEqual([real.id]);
  });
});

describe('a null view', () => {
  it('sends nothing, takes what arrives, and ends complete', async () => {
    const [atAsha, atBina] = await sync(
      { store: createMemoryStore([reading(T, asha.deviceId)]), view: null },
      { store: createMemoryStore([reading(T, bina.deviceId)]) },
    );
    expect([atAsha.status, atBina.status]).toEqual(['complete', 'complete']);
    expect([atAsha.received.inserted, atBina.received.inserted]).toEqual([1, 0]);
    expect(atBina.peerView).toBeNull();
  });
});

describe('rows written behind the cursor', () => {
  const first = reading(T, asha.deviceId);
  const late = reading(T - 60_000, asha.deviceId);

  it('are named by the side that lacks them, and arrive when it asks for the whole log', async () => {
    const store = createMemoryStore();
    await sync({ store: createMemoryStore([first]) }, { store });

    const ashas = createMemoryStore([first, late]);
    const [, short] = await sync({ store: ashas }, { store });
    expect(short.status).toBe('complete');
    expect(store.rows.has(late.id)).toBe(false);
    expect(short.behind).toEqual([{ deviceId: asha.deviceId, rows: 1 }]);

    const [, whole] = await sync(
      { store: ashas },
      { store, askWhole: short.behind.map((log) => log.deviceId) },
    );
    expect(store.rows.has(late.id)).toBe(true);
    expect(whole.received).toMatchObject({ inserted: 1, skipped: 1 });

    const [, after] = await sync({ store: ashas }, { store });
    expect(after.behind).toEqual([]);
  });

  it('are counted as the view shows them, so a hidden row is not told of', async () => {
    const store = createMemoryStore([first]);
    const view = { ...FULL_VIEW, project: (row: SyncEntry) => (row.id === late.id ? null : row) };
    const [, atBina] = await sync({ store: createMemoryStore([first, late]), view }, { store });
    expect(atBina.behind).toEqual([]);
  });

  it('are named when a wider view shows rows an earlier one held back', async () => {
    const store = createMemoryStore([first]);
    const [, atBina] = await sync({ store: createMemoryStore([first, late]) }, { store });
    expect(atBina.behind).toEqual([{ deviceId: asha.deviceId, rows: 1 }]);
  });

  it('are not counted when the sender turns `countHeld` off', async () => {
    const [, atBina] = await sync(
      { store: createMemoryStore([first, late]), countHeld: false },
      { store: createMemoryStore([first]) },
    );
    expect(atBina.behind).toEqual([]);
  });

  it('do not happen to a row timed by `nextRowTime`', async () => {
    const store = createMemoryStore([first]);
    const time = nextRowTime({ now: T - 60_000, own: first.id, others: null });
    const ahead = reading(time, asha.deviceId);
    const [, atBina] = await sync({ store: createMemoryStore([first, ahead]) }, { store });
    expect(store.rows.has(ahead.id)).toBe(true);
    expect(atBina.behind).toEqual([]);
  });
});
