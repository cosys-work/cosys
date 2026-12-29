import { fromBase64 } from './deps.ts';
import { verifyAssertion } from './assertions.ts';
import type { SyncEntry } from './messages.ts';
import { environment } from './environment.ts';

/**
 * **An operator's invitation, and its vetting, as the public posts app reads them** (ADR-25 §3;
 * the SOMA handoff, WP-3). Two uses motivate it in this package: the operator's tool writes an
 * invitation (`packages/bridge-nostr`'s `makeInvitation`, which imports the prefix and the shape
 * from here) and SOMA reads one; the operator signs `vetted_by` (`vetInvitee`) and SOMA checks it.
 * Neither names a host or a health kind.
 *
 * @module
 */

/** How an invitation is written for the app to read. */
export const INVITATION_PREFIX = 'cosys-invite/1/';

/** An operator's invitation: whose `vetted_by` the invitee will get, the code, and until when. */
export interface Invitation {
  /** The operator's directory key, lowercase hex. */
  readonly operator: string;
  /** The code the provisioning service spends once per person, 32 hex characters. */
  readonly code: string;
  /** ISO 8601. */
  readonly until: string;
}

/** An invitation read back, or null when the text is not one or has expired. */
export function readInvitation(text: string, now: number = environment().now()): Invitation | null {
  // A chat app may wrap it over lines, and a sender may write base64 for a URL.
  const trimmed = text.replace(/\s+/g, '');
  if (!trimmed.startsWith(INVITATION_PREFIX)) return null;
  try {
    const value = JSON.parse(
      new TextDecoder().decode(
        fromBase64(trimmed.slice(INVITATION_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/')),
      ),
    ) as Partial<Invitation>;
    if (!/^[0-9a-f]{64}$/.test(value.operator ?? '') || !/^[0-9a-f]{32}$/.test(value.code ?? '')) return null;
    const until = Date.parse(value.until ?? '');
    if (!Number.isFinite(until) || until < now) return null;
    return { operator: value.operator!, code: value.code!, until: value.until! };
  } catch {
    return null;
  }
}

/** What a believed `vetted_by` says: who vetted the unit, and whether it granted redistribution. */
export interface Vetting {
  /** The operator's directory key that signed it. */
  readonly operator: string;
  /** Whether the profile granted a paired clinic leave to carry its public posts (ADR-20 §16). */
  readonly redistribution: boolean;
}

/**
 * Whether `row` is a `vetted_by` about `unit`, signed by one of `operators` and within its window;
 * the vetting when it is, `null` otherwise. The receiver decides which operators it believes.
 */
export function vettingOf(
  row: Pick<SyncEntry, 'id' | 'kind' | 'deviceId' | 'occurredAt' | 'payload'>,
  unit: string,
  operators: readonly string[],
  now: number = environment().now(),
): Vetting | null {
  // The operators this reader believes are the directory keys a vetting counts from (PLAN M50-5).
  const verified = verifyAssertion(row, { receiver: unit, clinics: [], now, directory: operators });
  if ('refused' in verified) return null;
  const { assertion, signer } = verified.payload;
  if (assertion.claim !== 'vetted_by' || !operators.includes(signer)) return null;
  if (!assertion.refs.some((ref) => ref.role === 'subject' && ref.kind === 'key' && ref.to === unit)) return null;
  return { operator: signer, redistribution: (assertion.licences ?? []).includes('redistribution') };
}
