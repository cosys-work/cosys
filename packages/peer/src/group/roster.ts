import { bytesToHex, ed25519, hexToBytes } from '../deps.ts';

const sign = ed25519.sign;
const signingPublicKey = ed25519.getPublicKey;
const verifySignature = ed25519.verify;

/**
 * The roster (ADR-35 §4; PLAN M51-4; moved here with M51-18): which devices are a group's, here a
 * clinic's computers. The rows' bytes and their context string are the clinic's as signed since
 * M51-4, so nothing stored changes.
 *
 * Which computers are the clinic's. A computer joining and a
 * computer retiring are rows signed with the clinic key, each binding the computer's device id to
 * the iroh endpoint it binds as a desk (`irohDeskEndpointId`). The roster is their fold, and the
 * fold does not depend on the order the rows arrived in, so every desk that holds the same rows
 * holds the same roster. A desk speaks to another desk only when that endpoint is on it.
 *
 * Retiring is final: a retired computer stays retired whatever join row turns up after, because a
 * computer gone for good (lost, stolen, sold) must not come back by replaying its old join row. A
 * computer that is to be used again joins as a new device, as a reinstall already does.
 */

export type RosterKind = 'join' | 'retire';

export interface RosterFields {
  /** A ULID, made where the row was signed. */
  readonly id: string;
  readonly kind: RosterKind;
  readonly deviceId: string;
  /** The desk endpoint, lowercase hex. */
  readonly endpointId: string;
  readonly at: string;
  /** The staff id of the person who retired a computer; null for a computer's own join. */
  readonly by: string | null;
}

export interface RosterRow extends RosterFields {
  /** The clinic key the row is signed with, lowercase hex. */
  readonly clinicKey: string;
  readonly signature: string;
}

export interface RosterMember {
  readonly deviceId: string;
  readonly endpointId: string;
  readonly joinedAt: string;
  readonly retiredAt: string | null;
}

const CONTEXT = 'cosys-clinic/roster/v1\n';
/**
 * Which roster a row belongs to, by the context its signature covers. The clinic's computers are
 * the default, so every row signed since M51-4 reads as before; an account's installs (PLAN M48-2,
 * `account/installs.ts`) sign under their own, so a row of one can never pass for the other.
 */
export type RosterContext = string;
const HEX_64 = /^[0-9a-f]{64}$/;
const HEX_128 = /^[0-9a-f]{128}$/;

/** What the signature covers, in one fixed key order, so the bytes are the same on every desk. */
function message(fields: RosterFields, clinicKey: string, context: RosterContext): Uint8Array {
  const body = JSON.stringify([clinicKey, fields.id, fields.kind, fields.deviceId, fields.endpointId, fields.at, fields.by]);
  return new TextEncoder().encode(context + body);
}

export function signRosterRow(seed: Uint8Array, fields: RosterFields, context: RosterContext = CONTEXT): RosterRow {
  if (!HEX_64.test(fields.endpointId)) throw new TypeError('a roster row names a desk endpoint in lowercase hex');
  const clinicKey = bytesToHex(signingPublicKey(seed));
  const row = { id: fields.id, kind: fields.kind, deviceId: fields.deviceId, endpointId: fields.endpointId, at: fields.at, by: fields.by };
  return { ...row, clinicKey, signature: bytesToHex(sign(message(row, clinicKey, context), seed)) };
}

/** Whether the row is this clinic's, signed with its key, and well formed. Never throws. */
export function verifyRosterRow(row: RosterRow, clinicKey: string, context: RosterContext = CONTEXT): boolean {
  if (row.clinicKey !== clinicKey || !HEX_64.test(clinicKey) || !HEX_128.test(row.signature) || !HEX_64.test(row.endpointId)) return false;
  if (row.kind !== 'join' && row.kind !== 'retire') return false;
  if (typeof row.deviceId !== 'string' || row.deviceId === '' || typeof row.id !== 'string' || row.id === '') return false;
  try {
    return verifySignature(hexToBytes(row.signature), message(row, clinicKey, context), hexToBytes(clinicKey));
  } catch {
    return false;
  }
}

/**
 * The roster: every computer that joined, with the endpoint of its latest join (by id) and when it
 * was retired, if it was (the earliest retire). Rows not signed with this clinic's key are left
 * out. A retire with no join yet held is kept, so the join that arrives later stays retired.
 */
export function foldRoster(rows: readonly RosterRow[], clinicKey: string, context: RosterContext = CONTEXT): readonly RosterMember[] {
  const joins = new Map<string, RosterRow>();
  const retired = new Map<string, string>();
  for (const row of rows) {
    if (!verifyRosterRow(row, clinicKey, context)) continue;
    if (row.kind === 'join') {
      const held = joins.get(row.deviceId);
      if (held === undefined || held.id < row.id) joins.set(row.deviceId, row);
    } else {
      const held = retired.get(row.deviceId);
      if (held === undefined || row.at < held) retired.set(row.deviceId, row.at);
    }
  }
  return [...joins.values()]
    .map((join) => ({ deviceId: join.deviceId, endpointId: join.endpointId, joinedAt: join.at, retiredAt: retired.get(join.deviceId) ?? null }))
    .sort((a, b) => (a.joinedAt === b.joinedAt ? (a.deviceId < b.deviceId ? -1 : 1) : a.joinedAt < b.joinedAt ? -1 : 1));
}

/** Whether a device has a row on the roster at all, joined or retired. */
export function onRosterAtAll(rows: readonly RosterRow[], clinicKey: string, deviceId: string): boolean {
  return rows.some((row) => row.deviceId === deviceId && verifyRosterRow(row, clinicKey));
}

/** The endpoints a desk speaks to: every computer joined and not retired (`Desk::set_roster`). */
export function activeEndpoints(members: readonly RosterMember[]): readonly string[] {
  return [...new Set(members.filter((member) => member.retiredAt === null).map((member) => member.endpointId))].sort();
}
