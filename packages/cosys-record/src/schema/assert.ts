/**
 * An assertion: a signed claim about units or rows, with no number in it (ADR-23 §5; PLAN M20-4).
 *
 * The row is a control kind, `assert`. Its payload is the claim, the key that signed it and the
 * signature, over the bytes `assertRowMessage` builds. **There is no numeric field anywhere in the
 * shape**: the claim is a name, what it is about is `refs`, and its validity is two timestamps, so
 * a score, a rank or a weight cannot be written into one (AGENTS.md C6; ADR-20 §10). Who may make
 * which claim is the signer's, by the table beside the claims (`CLAIM_SIGNERS`), and is checked by
 * whoever receives it (`@cosys/peer`'s `verifyAssertion`).
 *
 * @module
 */

import { z } from 'zod';

import { ASSERT_CLAIMS, ASSERT_LICENCES, type AssertClaim, type AssertLicence } from '../claims.ts';
import { SINK_PURPOSES, type SinkPurpose } from '../derived.ts';
import { incidenceSchema } from '../refs.ts';
import { signedRowMessage, type SignedRowHeader } from '../signed.ts';
import { isoTimestamp } from './common.ts';

const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const hex128 = z.string().regex(/^[0-9a-f]{128}$/);

/** The longest name a family member signs for themselves, in code points (as a display name). */
export const NAMED_AS_MAX = 64;

/** The most areas one `agent_for` may cover. */
export const AGENT_AREAS_MAX = 16;

/** The context line that opens the bytes an assertion's signature covers (`assertRowMessage`). */
export const ASSERT_CONTEXT = 'tapp-assert/row/v1';

/**
 * A claim, what it is about, and when it holds. `refs` names at least one `subject`, and
 * `validUntil`, when given, is later than `validFrom`.
 */
export const assertionSchema: z.ZodObject<
  {
    claim: z.ZodEnum<z.core.util.ToEnum<AssertClaim>>;
    refs: z.ZodArray<typeof incidenceSchema>;
    validFrom: z.ZodISODateTime;
    validUntil: z.ZodOptional<z.ZodISODateTime>;
    evidence: z.ZodOptional<z.ZodArray<typeof incidenceSchema>>;
    licences: z.ZodOptional<z.ZodArray<z.ZodEnum<z.core.util.ToEnum<AssertLicence>>>>;
    purpose: z.ZodOptional<z.ZodEnum<z.core.util.ToEnum<SinkPurpose>>>;
    name: z.ZodOptional<z.ZodString>;
    areas: z.ZodOptional<z.ZodArray<z.ZodString>>;
  },
  z.core.$strict
> = z
  .strictObject({
    claim: z.enum(ASSERT_CLAIMS),
    /** What the claim is about; at least one `subject`. */
    refs: z.array(incidenceSchema).min(1).max(16),
    validFrom: isoTimestamp,
    validUntil: isoTimestamp.optional(),
    /** Rows or blobs the claim rests on, such as a witnessed log entry (ADR-17 §4a). */
    evidence: z.array(incidenceSchema).max(8).optional(),
    /**
     * What a `vetted_by` grants beside the vetting (2026-10-30, ADR-25 §3), each once; on no other
     * claim. Absent, an assertion's bytes are what they were before the field existed.
     */
    licences: z.array(z.enum(ASSERT_LICENCES)).min(1).max(ASSERT_LICENCES.length).optional(),
    /**
     * A `sink_for`'s purpose (2026-11-11, ADR-27 §4, rule 2), on it and on no other claim. Absent,
     * an assertion's bytes are what they were before the field existed.
     */
    purpose: z.enum(SINK_PURPOSES).optional(),
    /**
     * A `named_as`'s name (2026-12-17, ADR-24 §2 call 7; PLAN S4b), on it and on no other claim: the
     * name a family member signs for themselves, one line of at most `NAMED_AS_MAX` code points, or
     * empty to clear it. Absent, an assertion's bytes are what they were before the field existed.
     */
    name: z
      .string()
      .refine((name) => [...name].length <= NAMED_AS_MAX, { message: 'a name is short' })
      .refine((name) => !/[\u0000-\u001f\u007f\u2028\u2029]/.test(name) && name.trim() === name, {
        message: 'a name is one line of text',
      })
      .optional(),
    /**
     * What an `agent_for` lets the program do (2026-12-30, ADR-49 §4), on it and on no other claim:
     * names from the app's own closed list, each once. A name the reader's list does not have covers
     * nothing there. Absent, an assertion's bytes are what they were before the field existed.
     */
    areas: z
      .array(z.string().regex(/^[a-z][a-z0-9_.-]{0,31}$/))
      .min(1)
      .max(AGENT_AREAS_MAX)
      .refine((areas) => new Set(areas).size === areas.length, { message: 'each area once' })
      .optional(),
  })
  .refine((assertion) => assertion.refs.some((ref) => ref.role === 'subject'), {
    message: 'an assertion is about at least one subject',
    path: ['refs'],
  })
  .refine(
    (assertion) =>
      assertion.licences === undefined ||
      (assertion.claim === 'vetted_by' &&
        new Set(assertion.licences).size === assertion.licences.length),
    { message: 'only a vetting grants a licence, and each once', path: ['licences'] },
  )
  .refine((assertion) => (assertion.claim === 'sink_for') === (assertion.purpose !== undefined), {
    message: 'a sink is appointed for one purpose, and only a sink',
    path: ['purpose'],
  })
  .refine((assertion) => (assertion.claim === 'named_as') === (assertion.name !== undefined), {
    message: 'only a member names themselves, and a naming carries a name',
    path: ['name'],
  })
  .refine(
    (assertion) =>
      assertion.claim !== 'named_as' ||
      (assertion.refs.length === 2 &&
        assertion.refs.filter((ref) => ref.role === 'subject' && ref.kind === 'key').length === 1 &&
        assertion.refs.filter((ref) => ref.role === 'peer' && ref.kind === 'key').length === 1),
    {
      // The family it is for is its `peer`, a core role, so the substrate reads it with no modality loaded.
      message: 'a naming is about its signer, for one family',
      path: ['refs'],
    },
  )
  .refine((assertion) => (assertion.claim === 'agent_for') === (assertion.areas !== undefined), {
    message: 'an agent is granted areas, and only an agent',
    path: ['areas'],
  })
  .refine((assertion) => assertion.claim !== 'agent_for' || assertion.validUntil !== undefined, {
    message: 'an agent’s grant has an end date',
    path: ['validUntil'],
  })
  .refine(
    (assertion) =>
      assertion.claim !== 'agent_for' ||
      (assertion.refs.length === 1 &&
        assertion.refs[0]?.role === 'subject' &&
        assertion.refs[0].kind === 'key' &&
        assertion.evidence === undefined),
    {
      // Any other ref could join the pseudonym to the person behind it (ADR-49 §1, §4).
      message: 'an agent’s grant names the agent’s key and nothing else',
      path: ['refs'],
    },
  )
  .refine(
    (assertion) =>
      assertion.validUntil === undefined ||
      Date.parse(assertion.validUntil) > Date.parse(assertion.validFrom),
    {
      message: 'an assertion stops being valid after it starts',
      path: ['validUntil'],
    },
  );

/** An assertion as parsed. */
export type Assertion = z.output<typeof assertionSchema>;
/**
 * An assertion as a writer supplies it, before parsing fills defaults such as an incidence's
 * `kind`.
 */
export type AssertionInput = z.input<typeof assertionSchema>;

/** An `assert` row's payload: the assertion, the key that signed it, and the signature. */
export const assertPayloadSchema: z.ZodObject<
  { assertion: typeof assertionSchema; signer: z.ZodString; signature: z.ZodString },
  z.core.$strict
> = z.strictObject({
  assertion: assertionSchema,
  /** The key that signed it, lowercase hex. */
  signer: hex64,
  /** Ed25519 by `signer` over `assertRowMessage`, lowercase hex. */
  signature: hex128,
});

/** An `assert` row's payload as parsed. */
export type AssertPayload = z.output<typeof assertPayloadSchema>;

/** What an assertion's signer signs: the context, the row header, the signer and the claim. */
export function assertRowMessage(
  header: SignedRowHeader,
  payload: { readonly assertion: AssertionInput; readonly signer: string },
): Uint8Array {
  return signedRowMessage(ASSERT_CONTEXT, header, [payload.signer, payload.assertion]);
}
