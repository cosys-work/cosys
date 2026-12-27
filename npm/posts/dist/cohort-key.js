import { z } from 'zod';
import { COHORT_KEY_KIND } from './kinds.js';
export { COHORT_KEY_KIND };
/**
 * **A cohort's key, handed to one member** (ADR-24 §2 as amended 2026-11-11, founder): the row a
 * holder writes to let another member manage the cohort, the key sealed to that member's own
 * identity key (`@cosys/peer`'s `sealCohortKey`). It travels to that member and nobody else, from
 * an account that holds the cohort (`audienceRoute`), and opens only for them; this module reads
 * its shape and nothing more. It is not a post: no feed shows it, and `current_entries` does not
 * either (migration `0031_`).
 */
const hex = (bytes) => z.string().regex(new RegExp(`^[0-9a-f]{${bytes * 2}}$`));
/** The sealed hand-over as it is stored and sent: `@cosys/peer`'s `SealedCohortKey`. */
export const cohortKeyPayloadSchema = z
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
/** The hand-over a row carries, or null when it is not one or does not parse. */
export function cohortKeyOf(row) {
    if (row.kind !== COHORT_KEY_KIND)
        return null;
    try {
        const parsed = cohortKeyPayloadSchema.safeParse(JSON.parse(row.payload));
        return parsed.success ? parsed.data : null;
    }
    catch {
        return null;
    }
}
