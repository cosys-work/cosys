import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { SyncEntry } from '@cosys/peer';
import { describe, expect, it } from 'vitest';

import { originOfDraft, type BridgeRowDraft, type Codec } from '../src/codec.ts';
import { listInbox, type Received } from '../src/inbox.ts';
import { runOnce } from '../src/loop.ts';
import type { Outbox } from '../src/outbox.ts';
import { createMemoryState } from '../src/state.ts';

/**
 * The loop's contract as shared vectors (ADR-22 call 5 as reversed for SOMA, 2026-11-01): the
 * scenarios in `vectors/loop.json`, run here against `runOnce` and in `rust/src/tests.rs` against
 * `cosys-bridge`'s `run_once`, so the TypeScript and Rust loops cannot drift apart unseen.
 */

type Script =
  | { outcome: 'write'; subject: string; origins: string[] }
  | { outcome: 'defer'; reason: string; subject?: string }
  | { outcome: 'refuse'; reason: string }
  | { outcome: 'throw' };

interface Run {
  now: string;
  pair?: Record<string, string>;
  arrive: { key: string; receivedAt: string; decode: Script }[];
  expect: {
    report: { written: number; rows: number; duplicate: number; deferred: number; refused: number };
    settled: [string, string, string | null][];
    delivered: [string, string[]][];
  };
}

const vectors = JSON.parse(
  readFileSync(fileURLToPath(new URL('./loop.json', import.meta.url)), 'utf8'),
) as {
  scenarios: { name: string; runs: Run[] }[];
};

/** A draft that names `origin`, which is all the loop reads of one. */
const draft = (origin: string) =>
  ({
    kind: 'bridge:import',
    occurredAt: '2026-11-01T00:00:00Z',
    body: { refs: [{ role: 'origin', to: origin }] },
  }) as unknown as BridgeRowDraft;

const scripted: Codec<Script> = {
  decode(item) {
    const script = item.object;
    if (script.outcome === 'throw') throw new Error('unreadable');
    if (script.outcome === 'write')
      return { outcome: 'write', subject: script.subject, rows: script.origins.map(draft) };
    return script;
  },
};

describe('the loop on the shared vectors', () => {
  it.each(vectors.scenarios.map((s) => [s.name, s] as const))('%s', async (_, scenario) => {
    const state = createMemoryState();
    for (const run of scenario.runs) {
      for (const [subject, account] of Object.entries(run.pair ?? {}))
        await state.pair(subject, account);
      const items: Received<Script>[] = run.arrive.map((a) => ({
        key: a.key,
        object: a.decode,
        raw: { mediaType: 'application/json', text: '' },
        receivedAt: a.receivedAt,
      }));
      const inbox = listInbox(items);
      const delivered: [string, string[]][] = [];
      const outbox: Outbox = {
        deliverRows: async (_account, rows) => rows,
        deliver: async (account, drafts) => {
          delivered.push([account, drafts.map((d) => originOfDraft(d)!)]);
          return drafts.map(
            (d) => ({ id: `${account}/${originOfDraft(d)}` }) as unknown as SyncEntry,
          );
        },
      };
      const report = await runOnce({
        inbox,
        codec: scripted,
        outbox,
        state,
        now: () => Date.parse(run.now),
      });
      expect(report).toEqual(run.expect.report);
      expect(inbox.settled.map((s) => [s.key, s.outcome, s.reason ?? null])).toEqual(
        run.expect.settled,
      );
      expect(delivered).toEqual(run.expect.delivered);
    }
  });
});
