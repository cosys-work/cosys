/**
 * The tombstone's payload: how a delete is written as an insert that names the row it hides.
 *
 * @module
 */
import { z } from 'zod';
/**
 * ADR-02 §1: a delete is an insert. The tombstone names the row it hides; nothing is ever
 * removed from `entries` except by `purge`.
 */
export declare const tombstonePayloadSchema: z.ZodObject<{
    targetId: z.ZodString;
    targetKind: z.ZodString;
    targetOccurredAt: z.ZodOptional<z.ZodISODateTime>;
}, z.core.$strict>;
/** A tombstone's payload as parsed. */
export type TombstonePayload = z.infer<typeof tombstonePayloadSchema>;
