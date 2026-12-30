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
import { type AssertClaim, type AssertLicence } from '../claims.js';
import { type SinkPurpose } from '../derived.js';
import { incidenceSchema } from '../refs.js';
import { type SignedRowHeader } from '../signed.js';
/** The longest name a family member signs for themselves, in code points (as a display name). */
export declare const NAMED_AS_MAX = 64;
/** The most areas one `agent_for` may cover. */
export declare const AGENT_AREAS_MAX = 16;
/** The context line that opens the bytes an assertion's signature covers (`assertRowMessage`). */
export declare const ASSERT_CONTEXT = "tapp-assert/row/v1";
/**
 * A claim, what it is about, and when it holds. `refs` names at least one `subject`, and
 * `validUntil`, when given, is later than `validFrom`.
 */
export declare const assertionSchema: z.ZodObject<{
    claim: z.ZodEnum<z.core.util.ToEnum<AssertClaim>>;
    refs: z.ZodArray<typeof incidenceSchema>;
    validFrom: z.ZodISODateTime;
    validUntil: z.ZodOptional<z.ZodISODateTime>;
    evidence: z.ZodOptional<z.ZodArray<typeof incidenceSchema>>;
    licences: z.ZodOptional<z.ZodArray<z.ZodEnum<z.core.util.ToEnum<AssertLicence>>>>;
    purpose: z.ZodOptional<z.ZodEnum<z.core.util.ToEnum<SinkPurpose>>>;
    name: z.ZodOptional<z.ZodString>;
    areas: z.ZodOptional<z.ZodArray<z.ZodString>>;
}, z.core.$strict>;
/** An assertion as parsed. */
export type Assertion = z.output<typeof assertionSchema>;
/**
 * An assertion as a writer supplies it, before parsing fills defaults such as an incidence's
 * `kind`.
 */
export type AssertionInput = z.input<typeof assertionSchema>;
/** An `assert` row's payload: the assertion, the key that signed it, and the signature. */
export declare const assertPayloadSchema: z.ZodObject<{
    assertion: typeof assertionSchema;
    signer: z.ZodString;
    signature: z.ZodString;
}, z.core.$strict>;
/** An `assert` row's payload as parsed. */
export type AssertPayload = z.output<typeof assertPayloadSchema>;
/** What an assertion's signer signs: the context, the row header, the signer and the claim. */
export declare function assertRowMessage(header: SignedRowHeader, payload: {
    readonly assertion: AssertionInput;
    readonly signer: string;
}): Uint8Array;
