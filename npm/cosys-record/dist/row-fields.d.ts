/**
 * Fields an app adds to every row, beside the ones the substrate knows.
 *
 * The first app kept three columns on each row, a glucose value and two about an AI's suggestion, and
 * the row format carried them for everyone (until 2026-12-27). They are that app's: a modality
 * registers its fields here, as it registers its kinds, and says what a row without one holds. A row
 * that arrives keeps the fields registered here and loses any other.
 *
 * An app types its fields by declaration merging:
 *
 * ```ts
 * import { z } from 'zod';
 * import { registerRowFields } from '@cosys/record/row-fields';
 *
 * declare module '@cosys/record/row-fields' {
 *   interface RowFields {
 *     readonly pinned: boolean | null;
 *   }
 * }
 * registerRowFields('notes', { pinned: { schema: z.boolean().nullable(), empty: null } });
 * ```
 *
 * @module
 */
import type { z } from 'zod';
/** The registered fields' types. Empty here: a modality adds its own by declaration merging. */
export interface RowFields {
}
/** What a modality says about one of its fields. */
export interface RowFieldSpec {
    /** Reads the field from a row that arrives. A row whose value it refuses is refused. */
    readonly schema: z.ZodType;
    /** What the field holds on a row that says nothing about it. The schema accepts it. */
    readonly empty: unknown;
}
/**
 * Adds a modality's row fields. Called once, at import time, by the module that defines them.
 * Registering a field again under the same name with the same `empty` is a no-op; a name that is the
 * substrate's or another modality's, or an `empty` its own schema refuses, is an error, and then none
 * of `fields` is registered.
 */
export declare function registerRowFields(modality: string, fields: Readonly<Record<string, RowFieldSpec>>): void;
/** Every registered field at its empty value, for a row being made: `{ ...blankRowFields(), id, … }`. */
export declare function blankRowFields(): RowFields;
/** The registered fields and what each says, in the order they were registered. */
export declare function rowFields(): readonly (readonly [string, RowFieldSpec])[];
