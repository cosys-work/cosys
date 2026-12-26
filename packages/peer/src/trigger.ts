import { bytesToHex, ed25519, fromBase64, hexToBytes, toBase64 } from './deps.ts';
import { environment } from './environment.ts';

/**
 * QR triggers (ADR-21 §7; PLAN M22-5): a signed request to open one thing, shown as a QR or a
 * link, `tapp://trigger/1/…`, by either app.
 *
 * **A trigger opens; it never acts.** It names what to open, a form, a plugin, or a patient's
 * record at a clinic's desk, and who signed it, and the app that reads it shows who asks for what
 * before anything happens, as an invite does. Opening a form shows the form; turning on a plugin
 * is still the patient's switch; opening a record still asks the role the desk's person holds. So
 * a trigger does nothing a tap could not.
 *
 * **This module checks the signature and the dates, and nothing about the signer.** Whether the
 * key that signed may ask for this is each app's: on a phone, the operator's directory key, a
 * clinic it paired with, or the provider whose believed listing it is (founder, 2026-10-24: "listed
 * providers and paired clinics"); at a clinic's desk, a patient it holds a share from. A trigger
 * names no host and carries no record, so a photograph of one tells its reader only what it asks.
 *
 * The bytes are a context line and the fields in a fixed order; the code is that array plus the
 * signature, base64url, short enough for a QR a phone reads at arm's length.
 */
export const TRIGGER_PREFIX = 'tapp://trigger/1/';
const CONTEXT = 'tapp-trigger/v1';

/** What a trigger may open. */
export const TRIGGER_OPENS = ['form', 'plugin', 'record'] as const;
export type TriggerOpen = (typeof TRIGGER_OPENS)[number];

/** How long a trigger may be valid, at most: a poster at a desk stays up for a while. */
export const TRIGGER_MAX_DAYS = 400;

export interface Trigger {
  readonly version: 1;
  /** The key that signed it, hex: a listing's provider, a clinic, the operator or a patient. */
  readonly signer: string;
  readonly open: TriggerOpen;
  /** The form's or plugin's id; empty for a record, which the signer's key names. */
  readonly id: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
}

export interface SignedTrigger extends Trigger {
  /** Ed25519 over `triggerBytes`, hex. */
  readonly signature: string;
}

const HEX64 = /^[0-9a-f]{64}$/;
const ID = /^[a-z][a-z0-9-]{1,31}$/;
const DAY = 86_400_000;
const utf8 = (text: string) => new TextEncoder().encode(text);

/** The bytes a trigger's signature covers. */
export function triggerBytes(trigger: Trigger): Uint8Array {
  return utf8(
    `${CONTEXT}\n${JSON.stringify([
      trigger.version,
      trigger.signer,
      trigger.open,
      trigger.id,
      trigger.issuedAt,
      trigger.expiresAt,
    ])}`,
  );
}

/** A trigger signed with `secretKey`, whose public half becomes its `signer`. */
export function signTrigger(
  request: {
    readonly open: TriggerOpen;
    readonly id: string;
    readonly issuedAt: string;
    readonly expiresAt: string;
  },
  secretKey: Uint8Array,
): SignedTrigger {
  const trigger: Trigger = {
    version: 1,
    signer: bytesToHex(ed25519.getPublicKey(secretKey)),
    ...request,
  };
  return { ...trigger, signature: bytesToHex(ed25519.sign(triggerBytes(trigger), secretKey)) };
}

/** Why a trigger is not read, or `null` when its signature and dates hold. */
export type TriggerProblem = 'shape' | 'signature' | 'not_yet' | 'expired' | 'too_long';

export function triggerProblem(
  trigger: SignedTrigger,
  now: number = environment().now(),
): TriggerProblem | null {
  const shape =
    trigger.version === 1 &&
    HEX64.test(trigger.signer) &&
    (TRIGGER_OPENS as readonly string[]).includes(trigger.open) &&
    (trigger.open === 'record' ? trigger.id === '' : ID.test(trigger.id)) &&
    !Number.isNaN(Date.parse(trigger.issuedAt)) &&
    !Number.isNaN(Date.parse(trigger.expiresAt)) &&
    /^[0-9a-f]{128}$/.test(trigger.signature);
  if (!shape) return 'shape';
  if (
    !ed25519.verify(
      hexToBytes(trigger.signature),
      triggerBytes(trigger),
      hexToBytes(trigger.signer),
    )
  )
    return 'signature';
  const issued = Date.parse(trigger.issuedAt);
  const expires = Date.parse(trigger.expiresAt);
  if (expires <= issued || expires - issued > TRIGGER_MAX_DAYS * DAY) return 'too_long';
  // A minute's grace either side: a desk and a phone a little apart in time still read a code
  // the other has just made.
  if (issued > now + 60_000) return 'not_yet';
  if (expires < now - 60_000) return 'expired';
  return null;
}

/** A trigger as the QR or link shows it. */
export function encodeTrigger(trigger: SignedTrigger): string {
  const json = JSON.stringify([
    trigger.signer,
    trigger.signature,
    trigger.open,
    trigger.id,
    trigger.issuedAt,
    trigger.expiresAt,
  ]);
  return (
    TRIGGER_PREFIX + toBase64(utf8(json)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  );
}

/** The trigger in a scanned, tapped or typed text, or `null`; not yet checked (`triggerProblem`). */
export function decodeTrigger(input: string): SignedTrigger | null {
  const trimmed = input.replace(/\s+/g, '');
  if (trimmed.slice(0, TRIGGER_PREFIX.length).toLowerCase() !== TRIGGER_PREFIX) return null;
  try {
    const padded = trimmed.slice(TRIGGER_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/');
    const bytes = fromBase64(padded + '='.repeat((4 - (padded.length % 4)) % 4));
    const fields = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
    if (!Array.isArray(fields) || fields.length !== 6) return null;
    const [signer, signature, open, id, issuedAt, expiresAt] = fields as unknown[];
    if (
      ![signer, signature, open, id, issuedAt, expiresAt].every(
        (field) => typeof field === 'string',
      )
    )
      return null;
    return {
      version: 1,
      signer: signer as string,
      signature: signature as string,
      open: open as TriggerOpen,
      id: id as string,
      issuedAt: issuedAt as string,
      expiresAt: expiresAt as string,
    };
  } catch {
    return null;
  }
}
