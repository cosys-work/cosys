import { expect, expectTypeOf, it } from 'vitest';

import { versionedReads } from '../src/index.ts';
import { prismaViews, prismaWith } from '../src/prisma.ts';
import { schema, visitsLog } from './visits.test-util.ts';

it('writes the views of a schema', () => {
  const text = prismaViews(schema);
  expect(text).toContain(`view HomeVisit {
  id String
  entity String
  author String
  stamp BigInt
  replacedAt BigInt? @map("replaced_at")
  doubted Boolean
  heartRate Float @map("heart_rate")
  drift Float?
  place String
  isOpen Boolean @map("is_open")
  personId String? @map("person_id")

  @@map("home_visit")
}`);
  expect(text).toContain('view HomeVisitVersions {');
  expect(text).toContain('@@map("home_visit_versions")');
});

it('offers the views of the client that was handed over, and nothing else of it', async () => {
  const log = await visitsLog();
  const names = ['person', 'homeVisit', 'deletionRequest'] as const;
  const view = { findMany: () => 'rows' };
  const all = Object.fromEntries(
    names.flatMap((n) => [
      [n, view],
      [`${n}Versions`, view],
    ]),
  );
  type Client = { homeVisit: typeof view; homeVisitVersions: typeof view; $disconnect(): void };
  const client = { ...all, $disconnect: () => undefined } as unknown as Client;
  const set = { log, run: async () => [], schema };
  const reads = versionedReads({ ...set, offers: { prisma: prismaWith(client) } });
  expect(Object.keys(reads.prisma).sort()).toEqual(Object.keys(all).sort());
  expectTypeOf<keyof typeof reads.prisma>().toEqualTypeOf<'homeVisit' | 'homeVisitVersions'>();
  // @ts-expect-error Drizzle was not handed over.
  expect(reads.drizzle).toBeUndefined();
  const old = { person: view };
  expect(() => versionedReads({ ...set, offers: { prisma: prismaWith(old) } })).toThrow(
    'has no personVersions',
  );
});
