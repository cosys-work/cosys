/**
 * The row that hands a cohort's key to one member: its payload schema and how it is read (ADR-24 §2).
 *
 * @module
 */
import type { SyncEntry } from '@cosys/record/row';
import { z } from 'zod';
import { COHORT_KEY_KIND } from './kinds.js';
export { COHORT_KEY_KIND };
/** The sealed hand-over as it is stored and sent: `@cosys/peer`'s `SealedCohortKey`. */
export declare const cohortKeyPayloadSchema: z.ZodObject<{
    v: z.ZodLiteral<1>;
    cohort: z.ZodString;
    member: z.ZodString;
    ephemeral: z.ZodString;
    nonce: z.ZodString;
    sealed: z.ZodString;
}, z.core.$strict>;
export type CohortKeyPayload = z.infer<typeof cohortKeyPayloadSchema>;
/** The hand-over a row carries, or null when it is not one or does not parse. */
export declare function cohortKeyOf(row: Pick<SyncEntry, 'kind' | 'payload'>): CohortKeyPayload | null;
