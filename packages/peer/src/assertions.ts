import {
  blankRowFields,
  assertPayloadSchema,
  CLAIM_SIGNERS,
  assertRowMessage,
  bytesToHex,
  ed25519,
  hexToBytes,
  type Assertion,
  type AssertionInput,
  type AssertPayload,
} from './deps.ts';
import type { SignedClinicEntry } from './clinic.ts';
import type { SyncEntry } from './messages.ts';
import { environment } from './environment.ts';

/**
 * Signing an assertion and checking one on arrival (ADR-23 §5; PLAN M20-4).
 *
 * An assertion is a signed claim about units or rows, with no number in it. The shape and the bytes
 * are `@cosys/record`'s; this is the half that needs keys, as `clinic-rows.ts` is for a clinic's
 * rows. **Nothing in the app writes or sends one yet**: `TRAVELS` keeps the kind off every grant,
 * and the route a `paired_with` needs (to the two parties it names, and nobody else) is owed
 * (`docs/cat-pub/progress.md`). What is here is what that route will be checked by.
 */

/** Signs `assertion` with `seed` as the row `header` describes. */
export function signAssertion(
  header: {
    readonly id: string;
    readonly deviceId: string;
    readonly occurredAt: string;
    readonly recordedAt: string;
  },
  assertion: AssertionInput,
  seed: Uint8Array,
): SyncEntry {
  const signer = bytesToHex(ed25519.getPublicKey(seed));
  const row = {
    id: header.id,
    kind: 'assert',
    deviceId: header.deviceId,
    occurredAt: header.occurredAt,
  };
  // Parsed before it is signed, so the bytes signed are the bytes a receiver rebuilds.
  const parsed = assertPayloadSchema.shape.assertion.parse(assertion);
  const payload = assertPayloadSchema.parse({
    assertion: parsed,
    signer,
    signature: bytesToHex(ed25519.sign(assertRowMessage(row, { assertion: parsed, signer }), seed)),
  });
  return {
    ...row,
    kind: 'assert',
    recordedAt: header.recordedAt,
    source: 'system',
    supersedesId: null,
    targetId: null,
    payload: JSON.stringify(payload),
    ...blankRowFields(),
  } as SyncEntry;
}

/**
 * Why `verifyAssertion` refused a row: not an `assert` row, a payload that does not parse, a
 * signature that does not verify against the signer it names, a claim whose `validFrom` is more
 * than a day ahead of the clock or whose `validUntil` has passed, or a clinic saying more than a
 * clinic may.
 */
export type AssertionRefusal =
  | 'not_assert'
  | 'shape'
  | 'signature'
  | 'not_yet'
  | 'expired'
  /** A clinic claimed something other than `paired_with` (ADR-23 call 3, 2026-10-21). */
  | 'clinic_claim'
  /** A clinic's `paired_with` about someone other than the patient receiving it (register item 21). */
  | 'other_patient'
  /** A claim about its own signer, which counts for nothing but `same_as` (PLAN M50-5). */
  | 'self_signed'
  /** A claim only a directory or an operator key may sign, signed by another key (PLAN M50-5). */
  | 'signer'
  /** A `named_as` about anyone but its signer: a member names only themselves (PLAN S4b). */
  | 'named_other';

/** What `verifyAssertion` checks an arriving row against: who is receiving it, and when. */
export interface AssertionContext {
  /** The receiving account's own key. */
  readonly receiver: string;
  /** The clinics this account paired with: an assertion signed by one of them is held to call 3. */
  readonly clinics: readonly string[];
  /** The clock, in epoch milliseconds, the claim's window is checked against. Defaults to the environment's clock (`environment.ts`). */
  readonly now?: number;
  /**
   * The directory keys this receiver believes: a claim the signer table gives the directory
   * (`licensed_clinic`, `bridge_of`, `vetted_by`) counts only from one of them. Absent, none.
   */
  readonly directory?: readonly string[];
  /** The operator keys directory entries name: an `operated_by` counts only from one. Absent, none. */
  readonly operators?: readonly string[];
}

/**
 * Whether an arriving `assert` row may be kept, and its payload when it may.
 *
 * The signature is checked against the signer the row names, the claim against its window, and a
 * clinic's claim against what a clinic may say: `paired_with`, about the receiving patient, and
 * nothing else (ADR-23 §5 and its call 3; the decision register's item 21). A claim from any other
 * signer is returned verified and no more: which keys a receiver believes about what is the
 * receiver's decision, made where the claim is used.
 */
export function verifyAssertion(
  row: Pick<SyncEntry, 'id' | 'kind' | 'deviceId' | 'occurredAt' | 'payload'>,
  context: AssertionContext,
): { readonly payload: AssertPayload } | { readonly refused: AssertionRefusal } {
  if (row.kind !== 'assert') return { refused: 'not_assert' };
  let json: unknown;
  try {
    json = JSON.parse(row.payload);
  } catch {
    return { refused: 'shape' };
  }
  const parsed = assertPayloadSchema.safeParse(json);
  if (!parsed.success) return { refused: 'shape' };
  const payload = parsed.data;
  const message = assertRowMessage(
    { id: row.id, kind: row.kind, deviceId: row.deviceId, occurredAt: row.occurredAt },
    payload,
  );
  if (!ed25519.verify(hexToBytes(payload.signature), message, hexToBytes(payload.signer))) {
    return { refused: 'signature' };
  }
  const now = context.now ?? environment().now();
  const { assertion } = payload;
  if (Date.parse(assertion.validFrom) > now + 86_400_000) return { refused: 'not_yet' };
  if (assertion.validUntil !== undefined && Date.parse(assertion.validUntil) < now)
    return { refused: 'expired' };
  if (context.clinics.includes(payload.signer)) {
    if (assertion.claim !== 'paired_with') return { refused: 'clinic_claim' };
    const subjects = assertion.refs.filter((ref) => ref.role === 'subject');
    if (!subjects.every((ref) => ref.kind === 'key' && ref.to === context.receiver))
      return { refused: 'other_patient' };
  }
  // **The signer table** (`CLAIM_SIGNERS`, ADR-23 §5 as amended; PLAN M50-5): no claim counts about its
  // own signer but `same_as`, and a claim the directory or an operator signs counts only from one.
  const rule = CLAIM_SIGNERS[assertion.claim];
  if (
    !rule.aboutItself &&
    assertion.refs.some(
      (ref) => ref.role === 'subject' && ref.kind === 'key' && ref.to === payload.signer,
    )
  )
    return { refused: 'self_signed' };
  if (rule.signer === 'directory' && !(context.directory ?? []).includes(payload.signer))
    return { refused: 'signer' };
  if (rule.signer === 'operator' && !(context.operators ?? []).includes(payload.signer))
    return { refused: 'signer' };
  // A family member's own name is theirs alone (ADR-24 §2 call 7; PLAN S4b): never one member for
  // another, and never the cohort's key for a member.
  if (
    assertion.claim === 'named_as' &&
    !assertion.refs.some(
      (ref) => ref.role === 'subject' && ref.kind === 'key' && ref.to === payload.signer,
    )
  )
    return { refused: 'named_other' };
  return { payload };
}

/**
 * The directory's signed clinic entry read as the first assertion (ADR-23 §5): an operator's
 * directory key says `licensed_clinic` about a clinic key, valid between the entry's dates. It is a
 * reading of the entry the phone already holds, not a second copy of it: its signature covers the
 * directory's bytes, and `clinicEntryProblem` is still what decides whether it is believed.
 */
export function licensedClinicAssertion(signed: SignedClinicEntry): {
  readonly assertion: Assertion;
  readonly signer: string;
} {
  return {
    signer: signed.signer,
    assertion: {
      claim: 'licensed_clinic',
      refs: [{ role: 'subject', to: signed.entry.clinicKey, kind: 'key' }],
      validFrom: signed.entry.issuedAt,
      validUntil: signed.entry.expiresAt,
    },
  };
}

/**
 * An operator's vetting of a key it invited to the public posts app (ADR-25 §3, Accepted
 * 2026-10-30): `vetted_by`, about the new unit's key, signed by the operator's directory signer
 * with `signAssertion`. It says the operator knows who holds the key, after its published vetting
 * standard, and nothing about who that is. `redistribution` grants a paired clinic leave to carry
 * the profile's public posts to its patients (ADR-20 §16); absent, it does not.
 */
export function vettedAssertion(input: {
  /** The vetted unit's key, lowercase hex. */
  readonly subject: string;
  readonly validFrom: string;
  readonly validUntil?: string;
  readonly redistribution?: boolean;
}): AssertionInput {
  return {
    claim: 'vetted_by',
    refs: [{ role: 'subject', to: input.subject, kind: 'key' }],
    validFrom: input.validFrom,
    ...(input.validUntil === undefined ? {} : { validUntil: input.validUntil }),
    ...(input.redistribution === true ? { licences: ['redistribution'] } : {}),
  };
}

/**
 * Whether a verified assertion vets `subject` with the redistribution licence, signed by one of
 * `operators` (the directory keys this reader believes). What a clinician's composer asks before
 * it carries an outside post (ADR-20 §16); a post whose author it does not answer yes for may be
 * referenced and not carried.
 */
export function grantsRedistribution(
  payload: AssertPayload,
  subject: string,
  operators: readonly string[],
): boolean {
  const { assertion, signer } = payload;
  return (
    assertion.claim === 'vetted_by' &&
    operators.includes(signer) &&
    assertion.refs.some(
      (ref) => ref.role === 'subject' && ref.kind === 'key' && ref.to === subject,
    ) &&
    (assertion.licences ?? []).includes('redistribution')
  );
}

/**
 * A pseudonym's grant to a program (ADR-49 §4): `agent_for`, about the program's own key, signed by
 * the pseudonym with `signAssertion`. It says which areas of the app the program may act in, and until
 * when. `mayAct` reads it.
 */
export function agentAssertion(input: {
  /** The program's own key, lowercase hex. */
  readonly agent: string;
  /** Names from the app's closed list of areas. */
  readonly areas: readonly string[];
  readonly validFrom: string;
  readonly validUntil: string;
}): AssertionInput {
  return {
    claim: 'agent_for',
    refs: [{ role: 'subject', to: input.agent, kind: 'key' }],
    validFrom: input.validFrom,
    validUntil: input.validUntil,
    areas: [...input.areas],
  };
}

/**
 * Taking an assertion back: `revoked`, about the row `id`. It counts only when the key that signed
 * that row signs this one too, which whoever reads it checks (`mayAct` does).
 */
export function revokingAssertion(input: {
  /** The id of the `assert` row it ends. */
  readonly id: string;
  readonly validFrom: string;
}): AssertionInput {
  return {
    claim: 'revoked',
    refs: [{ role: 'subject', to: input.id, kind: 'entry' }],
    validFrom: input.validFrom,
  };
}
