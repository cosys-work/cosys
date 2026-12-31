import { bytesToHex, ed25519, hexToBytes } from '../deps.ts';
import { type RotationChain, type RotationRow, verifyRotation } from './rotation.ts';

/**
 * **Her guardians vouch for a new key when the old one is lost** (ADR-03 S11b; founder, 2026-12-30:
 * "Paired guardians"). The records, pure: nothing here reads or writes a store.
 *
 * A rotation record needs the old key's signature, so a key that is gone, with no backup to bring
 * it back, cannot be rotated. This is the path for that case, in three records:
 *
 * - **Her guardian list**, signed by her key while she still holds it: the keys of the people she
 *   paired with who may vouch, how many of them must, and how many days a recovery waits.
 * - **A recovery**: a new key she made on a new phone names the lost key, and signs that it is hers.
 *   Each guardian, in her presence, checks the code on her new phone and signs the same words with
 *   their own key. Nobody but her makes the key: guardians vouch, and never create one
 *   (`personal_beyond_quorum`, the patient app's `docs/design/coercion-and-assisted-use.md`).
 * - **A refusal**, signed by the lost key. A phone that still holds it, hers or a thief's, can stop
 *   the recovery during the wait.
 *
 * A peer takes the recovery as it takes a rotation (`foldChain`) once enough guardians on the list
 * the lost key signed have vouched, the wait is over, and no refusal came. A lost key that also
 * signed a rotation to another key is a fork: the chain stops at the lost key and neither is taken,
 * because two people then hold it.
 *
 * The signed words are `cosys-account/...`, beside the rotation record's (`./rotation.ts`). They
 * came here unchanged from the patient app (cosys-work/tda, `packages/peer-data`), whose phones and
 * clinic desk already sign and read them; `guardians-vectors-v1.json` pins them for other readers.
 *
 * @module
 */
const ROSTER_CONTEXT = 'cosys-account/guardians/v1\n';
const RECOVERY_CONTEXT = 'cosys-account/recovery/v1\n';
const REFUSAL_CONTEXT = 'cosys-account/recovery-refusal/v1\n';
const HEX_64 = /^[0-9a-f]{64}$/;
const HEX_128 = /^[0-9a-f]{128}$/;
const DAY_MS = 86_400_000;

/** The fewest days a recovery waits: long enough for a phone that still holds the key to answer. */
export const MIN_WAIT_DAYS = 2;
/** The wait her guardian list names unless she chooses another. */
export const DEFAULT_WAIT_DAYS = 7;
/** The most guardians a list names. */
export const MAX_GUARDIANS = 9;

const encode = (context: string, fields: readonly unknown[]) =>
  new TextEncoder().encode(context + JSON.stringify(fields));

const isHex64 = (value: unknown): value is string => typeof value === 'string' && HEX_64.test(value);
const isHex128 = (value: unknown): value is string => typeof value === 'string' && HEX_128.test(value);
const isTime = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 64;

// ── Her guardian list ────────────────────────────────────────────────────────────────────────

export interface GuardianListFields {
  readonly id: string;
  /** Her key, which signs the list. */
  readonly account: string;
  /** Her guardians' keys, each a person she paired with, sorted. */
  readonly guardians: readonly string[];
  /** How many of them must vouch for a recovery. */
  readonly threshold: number;
  /** How many days a recovery waits before it counts. */
  readonly waitDays: number;
  readonly at: string;
}

export interface GuardianList extends GuardianListFields {
  readonly kind: 'guardians';
  readonly signature: string;
}

function listWords(fields: GuardianListFields): Uint8Array {
  return encode(ROSTER_CONTEXT, [
    fields.id,
    fields.account,
    [...fields.guardians],
    fields.threshold,
    fields.waitDays,
    fields.at,
  ]);
}

function listWellFormed(fields: GuardianListFields): boolean {
  if (!isId(fields.id) || !isHex64(fields.account) || !isTime(fields.at)) return false;
  if (!Array.isArray(fields.guardians) || fields.guardians.length === 0) return false;
  if (fields.guardians.length > MAX_GUARDIANS) return false;
  if (!fields.guardians.every(isHex64) || new Set(fields.guardians).size !== fields.guardians.length) return false;
  if (fields.guardians.includes(fields.account)) return false;
  if ([...fields.guardians].sort().join() !== fields.guardians.join()) return false;
  if (!Number.isInteger(fields.threshold) || fields.threshold < 1) return false;
  if (fields.threshold > fields.guardians.length) return false;
  return Number.isInteger(fields.waitDays) && fields.waitDays >= MIN_WAIT_DAYS && fields.waitDays <= 90;
}

/** Her guardian list, signed with her key's seed. Throws on a list that would not verify. */
export function signGuardianList(
  seed: Uint8Array,
  fields: Omit<GuardianListFields, 'account'>,
): GuardianList {
  const account = bytesToHex(ed25519.getPublicKey(seed));
  const signed: GuardianListFields = {
    id: fields.id,
    account,
    guardians: [...new Set(fields.guardians)].sort(),
    threshold: fields.threshold,
    waitDays: fields.waitDays,
    at: fields.at,
  };
  if (!listWellFormed(signed)) throw new RangeError('a guardian list names 1 to 9 people she paired with, how many must vouch, and a wait of at least 2 days');
  return { kind: 'guardians', ...signed, signature: bytesToHex(ed25519.sign(listWords(signed), seed)) };
}

/** Whether a value is a guardian list her key signed. Never throws. */
export function verifyGuardianList(value: unknown): value is GuardianList {
  if (typeof value !== 'object' || value === null) return false;
  const list = value as GuardianList;
  if (list.kind !== 'guardians' || !listWellFormed(list) || !isHex128(list.signature)) return false;
  return ed25519.verify(hexToBytes(list.signature), listWords(list), hexToBytes(list.account));
}

// ── A recovery and the guardians' vouches ────────────────────────────────────────────────────

export interface RecoveryFields {
  readonly id: string;
  /** The key she lost. */
  readonly from: string;
  /** The key she made on her new phone. */
  readonly to: string;
  readonly at: string;
}

export interface Vouch {
  /** The guardian's key. */
  readonly guardian: string;
  /** The guardian's signature over the recovery's words. */
  readonly signature: string;
}

export interface Recovery extends RecoveryFields {
  readonly kind: 'recovery';
  /** The new key's signature: she holds it. */
  readonly toSignature: string;
  readonly vouches: readonly Vouch[];
}

function recoveryWords(fields: RecoveryFields): Uint8Array {
  return encode(RECOVERY_CONTEXT, [fields.id, fields.from, fields.to, fields.at]);
}

/** A recovery her new key signs, naming the key she lost; no guardian has vouched yet. */
export function signRecovery(
  newSeed: Uint8Array,
  fields: { readonly id: string; readonly from: string; readonly at: string },
): Recovery {
  const to = bytesToHex(ed25519.getPublicKey(newSeed));
  if (!isHex64(fields.from) || fields.from === to) throw new TypeError('a recovery names the key she lost, and a new one');
  const signed: RecoveryFields = { id: fields.id, from: fields.from, to, at: fields.at };
  return {
    kind: 'recovery',
    ...signed,
    toSignature: bytesToHex(ed25519.sign(recoveryWords(signed), newSeed)),
    vouches: [],
  };
}

/** Whether a recovery is well formed and her new key signed it; vouches are not counted here. */
export function verifyRecoveryClaim(value: unknown): value is Recovery {
  if (typeof value !== 'object' || value === null) return false;
  const row = value as Recovery;
  if (row.kind !== 'recovery' || !isId(row.id) || !isTime(row.at)) return false;
  if (!isHex64(row.from) || !isHex64(row.to) || row.from === row.to) return false;
  if (!isHex128(row.toSignature) || !Array.isArray(row.vouches)) return false;
  return ed25519.verify(hexToBytes(row.toSignature), recoveryWords(row), hexToBytes(row.to));
}

/** A guardian's vouch for a recovery, signed with the guardian's own key's seed. */
export function signVouch(guardianSeed: Uint8Array, recovery: Recovery): Vouch {
  if (!verifyRecoveryClaim(recovery)) throw new TypeError('that is not a recovery her new key signed');
  return {
    guardian: bytesToHex(ed25519.getPublicKey(guardianSeed)),
    signature: bytesToHex(ed25519.sign(recoveryWords(recovery), guardianSeed)),
  };
}

/** Whether a vouch is a signature over this recovery by the key it names. Never throws. */
export function verifyVouch(recovery: RecoveryFields, vouch: unknown): vouch is Vouch {
  if (typeof vouch !== 'object' || vouch === null) return false;
  const one = vouch as Vouch;
  if (!isHex64(one.guardian) || !isHex128(one.signature)) return false;
  return ed25519.verify(hexToBytes(one.signature), recoveryWords(recovery), hexToBytes(one.guardian));
}

/** The recovery with a vouch added, once per guardian. */
export function withVouch(recovery: Recovery, vouch: Vouch): Recovery {
  if (!verifyVouch(recovery, vouch)) throw new TypeError('that vouch is not for this recovery');
  if (recovery.vouches.some((one) => one.guardian === vouch.guardian)) return recovery;
  return { ...recovery, vouches: [...recovery.vouches, vouch] };
}

// ── A refusal by the lost key ────────────────────────────────────────────────────────────────

export interface Refusal {
  readonly kind: 'recovery-refusal';
  /** The recovery refused. */
  readonly recovery: string;
  /** The key the recovery named as lost, which signs the refusal. */
  readonly from: string;
  readonly at: string;
  readonly signature: string;
}

function refusalWords(fields: Omit<Refusal, 'kind' | 'signature'>): Uint8Array {
  return encode(REFUSAL_CONTEXT, [fields.recovery, fields.from, fields.at]);
}

/** A refusal of a recovery, signed by the key it named as lost. */
export function signRefusal(seed: Uint8Array, recovery: RecoveryFields, at: string): Refusal {
  const from = bytesToHex(ed25519.getPublicKey(seed));
  if (from !== recovery.from) throw new TypeError('only the key a recovery names may refuse it');
  const fields = { recovery: recovery.id, from, at };
  return { kind: 'recovery-refusal', ...fields, signature: bytesToHex(ed25519.sign(refusalWords(fields), seed)) };
}

/** Whether a value is a refusal its key signed. Never throws. */
export function verifyRefusal(value: unknown): value is Refusal {
  if (typeof value !== 'object' || value === null) return false;
  const one = value as Refusal;
  if (one.kind !== 'recovery-refusal' || !isId(one.recovery) || !isHex64(one.from) || !isTime(one.at)) return false;
  if (!isHex128(one.signature)) return false;
  return ed25519.verify(hexToBytes(one.signature), refusalWords(one), hexToBytes(one.from));
}

// ── Whether a recovery counts ────────────────────────────────────────────────────────────────

export type RecoveryStanding =
  | { readonly kind: 'stands' }
  /** Enough guardians vouched; it counts from `until` unless refused first. */
  | { readonly kind: 'waiting'; readonly until: string }
  /** Fewer guardians on her list vouched than it asks for. */
  | { readonly kind: 'short'; readonly vouched: number; readonly threshold: number }
  /** The lost key refused it. */
  | { readonly kind: 'refused' }
  /** No guardian list the lost key signed before the recovery: nobody can vouch. */
  | { readonly kind: 'no-guardians' }
  | { readonly kind: 'invalid' };

/**
 * The guardian list in force for a key at a time: the latest list that key signed no later than
 * then. A list signed after the recovery cannot change who vouches for it.
 */
export function listInForce(lists: readonly unknown[], account: string, at: string): GuardianList | null {
  const before = Date.parse(at);
  let found: GuardianList | null = null;
  for (const list of lists) {
    if (!verifyGuardianList(list) || list.account !== account || Date.parse(list.at) > before) continue;
    if (found === null || Date.parse(list.at) > Date.parse(found.at)) found = list;
  }
  return found;
}

/** Whether a recovery counts now, under the lists and refusals a phone holds. */
export function recoveryStanding(
  recovery: unknown,
  lists: readonly unknown[],
  refusals: readonly unknown[],
  now: number,
): RecoveryStanding {
  if (!verifyRecoveryClaim(recovery)) return { kind: 'invalid' };
  if (refusals.some((one) => verifyRefusal(one) && one.recovery === recovery.id && one.from === recovery.from))
    return { kind: 'refused' };
  const list = listInForce(lists, recovery.from, recovery.at);
  if (list === null) return { kind: 'no-guardians' };
  const vouched = new Set(
    recovery.vouches
      .filter((vouch) => list.guardians.includes(vouch.guardian) && verifyVouch(recovery, vouch))
      .map((vouch) => vouch.guardian),
  ).size;
  if (vouched < list.threshold) return { kind: 'short', vouched, threshold: list.threshold };
  const until = Date.parse(recovery.at) + list.waitDays * DAY_MS;
  if (now < until) return { kind: 'waiting', until: new Date(until).toISOString() };
  return { kind: 'stands' };
}

// ── Her chain, with rotations and recoveries ────────────────────────────────────────────────

interface Step {
  readonly from: string;
  readonly to: string;
  readonly at: string;
}

/**
 * Her chain from the key a receiver paired with, folding her rotations and the recoveries that
 * stand, as `foldRotations` (`./rotation.ts`) folds rotations alone: the same in any order; a key
 * that names two successors, by rotation or recovery, ends the chain there; a step back to a key
 * already on the chain is passed over. The result is a `RotationChain`, so `signedInChain` checks a
 * row against it unchanged.
 */
export function foldChain(
  rotations: readonly RotationRow[],
  recoveries: readonly unknown[],
  lists: readonly unknown[],
  refusals: readonly unknown[],
  paired: string,
  now: number,
): RotationChain {
  const steps: Step[] = [
    ...rotations.filter(verifyRotation),
    ...recoveries.filter(
      (row): row is Recovery => recoveryStanding(row, lists, refusals, now).kind === 'stands',
    ),
  ];
  const keys = [paired];
  const since = new Map<string, string>();
  let forkedAt: string | null = null;
  for (;;) {
    const at = keys[keys.length - 1]!;
    const next = new Map<string, Step>();
    for (const step of steps) {
      if (step.from !== at || keys.includes(step.to)) continue;
      const held = next.get(step.to);
      if (held === undefined || Date.parse(step.at) < Date.parse(held.at)) next.set(step.to, step);
    }
    if (next.size === 0) break;
    if (next.size > 1) {
      forkedAt = [...next.values()].reduce((a, b) => (Date.parse(b.at) < Date.parse(a.at) ? b : a)).at;
      break;
    }
    const [step] = [...next.values()];
    keys.push(step!.to);
    since.set(step!.to, step!.at);
  }
  return { keys, since, current: keys[keys.length - 1]!, forked: forkedAt !== null, forkedAt };
}

