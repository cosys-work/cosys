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

import { SUBSTRATE } from './refs.ts';
import { sharedMap } from './shared.ts';

/** The registered fields' types. Empty here: a modality adds its own by declaration merging. */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- filled by declaration merging
export interface RowFields {}

/** What a modality says about one of its fields. */
export interface RowFieldSpec {
  /** Reads the field from a row that arrives. A row whose value it refuses is refused. */
  readonly schema: z.ZodType;
  /** What the field holds on a row that says nothing about it. The schema accepts it. */
  readonly empty: unknown;
}

const registry = sharedMap<string, RowFieldSpec & { readonly modality: string }>(
  'row-fields',
  () => [],
);

/** The substrate's own names, and the two a sender keeps to itself, which no field may take. */
const TAKEN: ReadonlySet<string> = new Set([
  ...['id', 'kind', 'occurredAt', 'recordedAt', 'deviceId', 'source', 'supersedesId', 'targetId'],
  ...['payload', 'supersededKind', 'supersededOccurredAt'],
]);

/**
 * Adds a modality's row fields. Called once, at import time, by the module that defines them.
 * Registering a field again under the same name with the same `empty` is a no-op; a name that is the
 * substrate's or another modality's, or an `empty` its own schema refuses, is an error, and then none
 * of `fields` is registered.
 */
export function registerRowFields(
  modality: string,
  fields: Readonly<Record<string, RowFieldSpec>>,
): void {
  if (modality === SUBSTRATE) throw new Error('the substrate has its fields already');
  for (const [name, { schema, empty }] of Object.entries(fields)) {
    if (!/^[a-z][A-Za-z0-9]{0,39}$/.test(name) || TAKEN.has(name))
      throw new Error(`\`${name}\` cannot name a row field`);
    if (!schema.safeParse(empty).success)
      throw new Error(`the row field \`${name}\` refuses its own empty value`);
    const owner = registry.get(name);
    if (owner === undefined) continue;
    if (owner.modality !== modality)
      throw new Error(
        `the row field \`${name}\` is already ${owner.modality}'s; ${modality} cannot register it`,
      );
    if (!Object.is(owner.empty, empty))
      throw new Error(`${modality} registered the row field \`${name}\` twice, differently`);
  }
  for (const [name, { schema, empty }] of Object.entries(fields))
    if (!registry.has(name)) registry.set(name, { modality, schema, empty });
}

/** Every registered field at its empty value, for a row being made: `{ ...blankRowFields(), id, … }`. */
export function blankRowFields(): RowFields {
  return Object.fromEntries(
    [...registry].map(([name, { empty }]) => [name, empty]),
  ) as unknown as RowFields;
}

/** The registered fields and what each says, in the order they were registered. */
export function rowFields(): readonly (readonly [string, RowFieldSpec])[] {
  return [...registry];
}
