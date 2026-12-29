import { describe, expect, it } from 'vitest';

import { registerMigration } from '../src/deps.ts';
import type { SyncEntry } from '../src/messages.ts';
import { downgradeView } from '../src/versions.ts';

/** The downgrade as a view (ADR-02 §4 as amended; PLAN M30-5). */
registerMigration({
  kind: 'test:note',
  to: 2,
  upgrade: (p) => ({ ...p, v: 2 }),
  downgrade: ({ v: _v, pinned: _p, ...p }) => p,
  loses: ['pinned'],
});

const row = (payload: object, kind = 'test:note'): SyncEntry =>
  ({
    id: '01K9000000000000000000000A',
    kind,
    occurredAt: '2026-11-11T00:00:00.000Z',
    recordedAt: '2026-11-11T00:00:00.000Z',
    deviceId: 'phone',
    source: 'manual',
    supersedesId: null,
    targetId: null,
    payload: JSON.stringify(payload),
    glucoseMgdl: null,
    aiModelId: null,
    aiSuggestion: null,
  }) as SyncEntry;
const all = { name: 'all', attachments: false, project: (r: SyncEntry) => r };

describe('the downgrade view', () => {
  it('sends a peer the version it reads, and a peer that says nothing version 1', () => {
    const newer = row({ text: 'x', v: 2, pinned: true });
    expect(JSON.parse(downgradeView(all, {}).project(newer)!.payload)).toEqual({ text: 'x' });
    expect(JSON.parse(downgradeView(all, { 'test:note': 2 }).project(newer)!.payload)).toEqual({
      text: 'x',
      v: 2,
      pinned: true,
    });
  });

  it('leaves an older payload and an unchanged kind alone, and sends nothing it cannot bring down', () => {
    expect(downgradeView(all, {}).project(row({ text: 'x' }))!.payload).toBe('{"text":"x"}');
    expect(downgradeView(all, {}).project(row({ a: 1 }, 'test:plain'))!.payload).toBe('{"a":1}');
    expect(downgradeView(all, {}).project(row({ text: 'x', v: 7 }))).toBeNull();
    expect(
      downgradeView({ ...all, project: () => null }, {}).project(row({ text: 'x', v: 2 })),
    ).toBeNull();
  });
});

/**
 * A signed row is never brought down (ADR-37 §12 as amended 2026-11-28, rule L1, call S8; PLAN
 * M64-1). No signed kind has a pair yet, so the test gives `assert`, which its author signs, a test
 * pair.
 */
registerMigration({
  kind: 'assert',
  to: 2,
  upgrade: (p) => ({ ...p, v: 2 }),
  downgrade: ({ v: _v, ...p }) => p,
  loses: [],
});

describe('a signed row through the downgrade view', () => {
  const signed = row({ claim: 'x', v: 2 }, 'assert');

  it('goes as signed to a peer that reads its version, and not at all to one that does not', () => {
    expect(downgradeView(all, { assert: 2 }).project(signed)!.payload).toBe(signed.payload);
    expect(downgradeView(all, {}).project(signed)).toBeNull();
    expect(downgradeView(all, {}).project(row({ claim: 'x' }, 'assert'))!.payload).toBe(
      '{"claim":"x"}',
    );
  });

  it('keeps every row it passes in its place: id, device, times and links (L4)', () => {
    const linked = {
      ...row({ text: 'x', v: 2, pinned: true }),
      supersedesId: '01K9000000000000000000000B',
      targetId: '01K9000000000000000000000C',
    };
    const place = [
      'id',
      'kind',
      'deviceId',
      'occurredAt',
      'recordedAt',
      'supersedesId',
      'targetId',
    ] as const;
    for (const given of [linked, signed, row({ text: 'y' })]) {
      const sent = downgradeView(all, {}).project(given);
      if (sent === null) continue;
      for (const field of place) expect(sent[field]).toBe(given[field]);
    }
  });
});
