/** A schema and records to ask the tables of versions and PrismQL the same questions about. */
import { generateSigningKey, sha256Hex } from '@cosys/crypto';
import { versioned } from '@cosys/meta';
import { defineSchema, deletionRequest, Engine, syntaxOf } from '@cosys/prismql';
import type Database from 'better-sqlite3';

import { memoryEngine, memoryVault, PenLog, signerOf, type Draft, type RowRunner } from '../src/index.ts';

const kept = versioned('categorical');
export const conceptOf = <const N extends string>(name: N) =>
  ({ name, version: 1, metatype: 'organisational', archetype: kept }) as const;
export const schema = defineSchema({
  person: {
    concept: conceptOf('person'),
    fields: { name: { type: 'string' } },
    relations: { visits: { kind: 'many', concept: 'homeVisit', role: 'person' } },
  },
  homeVisit: {
    concept: conceptOf('home-visit'),
    fields: {
      heartRate: { type: 'number' },
      drift: { type: 'number', optional: true },
      place: { type: 'string', oneOf: ['home', 'clinic'] },
      isOpen: { type: 'boolean' },
    },
    relations: { person: { kind: 'one', concept: 'person', role: 'person' } },
    delete: 'deletionRequest',
  },
  deletionRequest,
});

export const runner =
  (db: Database.Database): RowRunner =>
  async (text, params) => {
    const s = db.prepare(text);
    if (s.reader) return s.all(...params) as Record<string, unknown>[];
    s.run(...params);
    return [];
  };

export const visitsLog = () =>
  PenLog.open({
    engine: memoryEngine(),
    vault: memoryVault(),
    signer: signerOf(generateSigningKey()),
    door: () => null,
    content: (_c, x) => x,
  });
export type VisitsLog = Awaited<ReturnType<typeof visitsLog>>;

/** Prisma's and Drizzle's JSON, answered by PrismQL over the log. */
export const askLog = (log: VisitsLog) =>
  syntaxOf(
    new Engine({
      ...{ schema, store: log, access: { may: () => true }, now: () => 1000 },
      ...{ authentic: () => true, hash: (t: string) => sha256Hex(new TextEncoder().encode(t)) },
    }),
    'ana',
  );

/** Adds 150 records, some of which replace or end another, and gives how many visits there were. */
export async function fill(log: VisitsLog, below: (n: number) => number): Promise<number> {
  const ids: { id: string; entity: string }[] = [];
  let stamp = 0;
  const add = async (concept: string, entity: string, refs: Draft['refs'], body: unknown) =>
    (await log.append([{ concept, stamp: ++stamp, entity, refs, body }]))[0] ?? '';
  for (let n = 0; n < 150; n++) {
    const entity = `v:${below(40)}`;
    const old = ids.filter((x) => x.entity === entity).at(-1);
    if (old && below(5) === 0) {
      const asks = [{ role: 'asks', target: old.id }];
      const why = { basis: 'legal', reason: 'asked' };
      const request = await add('deletion-request@1', entity, asks, why);
      const refs = [
        { role: 'retracts', target: old.id },
        { role: 'answers', target: request },
      ];
      await add('home-visit@1', entity, refs, null);
      continue;
    }
    const refs = old && below(3) ? [{ role: 'supersedes', target: old.id }] : [];
    const id = await add('home-visit@1', entity, refs, {
      heartRate: below(4) + 0.5,
      place: ['home', 'clinic'][below(2)],
      isOpen: below(2) === 1,
      ...(below(2) ? { drift: below(3) - 1 } : {}),
    });
    ids.push({ id, entity });
  }
  return ids.length;
}
