/**
 * The row that hands a cohort's key to one member: its payload schema and how it is read (ADR-24 §2).
 *
 * @module
 */
import type { SyncEntry } from '@cosys/record/row';
import { z } from 'zod';

import { COHORT_KEY_KIND } from './kinds.ts';

export { COHORT_KEY_KIND };

/**
 * **A cohort's key, handed to one member** (ADR-24 §2 as amended 2026-11-11, founder): the row a
 * holder writes to let another member manage the cohort, the key sealed to that member's own
 * identity key (`@cosys/peer`'s `sealCohortKey`). It travels to that member and nobody else, from
 * an account that holds the cohort (`audienceRoute`), and opens only for them; this module reads
 * its shape and nothing more. It is not a post: no feed shows it, and `current_entries` does not
 * either (migration `0031_`).
 */
const hex = (bytes: number) => z.string().regex(new RegExp(`^[0-9a-f]{${bytes * 2}}$`));

/** The sealed hand-over as it is stored and sent: `@cosys/peer`'s `SealedCohortKey`. */
export const cohortKeyPayloadSchema: z.ZodObject<
  {
    v: z.ZodLiteral<1>;
    cohort: z.ZodString;
    member: z.ZodString;
    ephemeral: z.ZodString;
    nonce: z.ZodString;
    sealed: z.ZodString;
  },
  z.core.$strict
> = z
  .object({
    v: z.literal(1),
    cohort: hex(32),
    member: hex(32),
    ephemeral: hex(32),
    nonce: hex(24),
    sealed: z
      .string()
      .regex(/^[A-Za-z0-9+/]+={0,2}$/)
      .max(128),
  })
  .strict();

export type CohortKeyPayload = z.infer<typeof cohortKeyPayloadSchema>;

/** The hand-over a row carries, or null when it is not one or does not parse. */
export function cohortKeyOf(row: Pick<SyncEntry, 'kind' | 'payload'>): CohortKeyPayload | null {
  if (row.kind !== COHORT_KEY_KIND) return null;
  try {
    const parsed = cohortKeyPayloadSchema.safeParse(JSON.parse(row.payload));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
