import { bytesToHex, ed25519, hexToBytes } from '../deps.ts';

/**
 * **A key rotation that keeps history** (ADR-03 S11b, decided 2026-11-28; PLAN M64-8).
 *
 * When her account key must stop signing (a phone she thinks was copied, a key she retires) she
 * makes a new key on her own device, and a **rotation record** names it. The old key signs the
 * record, which is what lets it speak for her; the new key signs it too, which shows the new key is
 * one she holds, so the old key can never hand her account to a key someone else made
 * (`personal_beyond_quorum`, `docs/design/coercion-and-assisted-use.md`).
 *
 * **Rows keep their bytes.** Nothing the old key signed is re-signed. A receiver folds her rotation
 * records into a **chain** from the key it paired with (`foldRotations`), and a row signed by a key
 * on the chain verifies under it while that key was hers (`signedInChain`): the key in force now,
 * or an earlier key for a row stamped no later than the rotation that retired it.
 *
 * **A fork stops the chain.** Two records from one key naming two different keys mean the key was
 * used by two people. The chain then ends at that key and is marked `forked`: the receiver takes
 * neither, and only the old key's rows from before the fork still verify: someone else holds it too.
 *
 * The case where the old key is gone and no backup brings it back, her guardians co-signing a new
 * key she makes in their presence after a waiting window, is S11b's second part.
 *
 * @module
 */
const ROTATION_CONTEXT = 'cosys-account/rotation/v1\n';
const HEX_64 = /^[0-9a-f]{64}$/;
const HEX_128 = /^[0-9a-f]{128}$/;

export interface RotationFields {
  /** A ULID, made where the record was signed. */
  readonly id: string;
  /** The key that stops signing, lowercase hex. */
  readonly from: string;
  /** The key that signs for her from now on, lowercase hex. */
  readonly to: string;
  readonly at: string;
}

export interface RotationRow extends RotationFields {
  /** The old key's signature: it speaks for her. */
  readonly fromSignature: string;
  /** The new key's signature: she holds it. */
  readonly toSignature: string;
}

export interface RotationChain {
  /** The keys in order, the paired key first and the key in force last. */
  readonly keys: readonly string[];
  /** When each key after the first took over, by key. */
  readonly since: ReadonlyMap<string, string>;
  /** The key in force now. */
  readonly current: string;
  /** Whether the chain stopped at a key that named two successors. */
  readonly forked: boolean;
  /** When it did: the earlier date of the records that disagree. Null when it did not. */
  readonly forkedAt: string | null;
}

function message(fields: RotationFields): Uint8Array {
  return new TextEncoder().encode(ROTATION_CONTEXT + JSON.stringify([fields.id, fields.from, fields.to, fields.at]));
}

/** A rotation record, signed by the old key's seed and the new key's. */
export function signRotation(
  fromSeed: Uint8Array,
  toSeed: Uint8Array,
  fields: { readonly id: string; readonly at: string },
): RotationRow {
  const from = bytesToHex(ed25519.getPublicKey(fromSeed));
  const to = bytesToHex(ed25519.getPublicKey(toSeed));
  if (from === to) throw new TypeError('a rotation names a different key');
  const signed: RotationFields = { id: fields.id, from, to, at: fields.at };
  const bytes = message(signed);
  return {
    ...signed,
    fromSignature: bytesToHex(ed25519.sign(bytes, fromSeed)),
    toSignature: bytesToHex(ed25519.sign(bytes, toSeed)),
  };
}

/** Whether a record is well formed and both its keys signed it. Never throws. */
export function verifyRotation(row: RotationRow): boolean {
  if (typeof row !== 'object' || row === null) return false;
  if (!HEX_64.test(row.from) || !HEX_64.test(row.to) || row.from === row.to) return false;
  if (!HEX_128.test(row.fromSignature) || !HEX_128.test(row.toSignature)) return false;
  if (typeof row.id !== 'string' || row.id === '' || typeof row.at !== 'string') return false;
  if (!Number.isFinite(Date.parse(row.at))) return false;
  try {
    const bytes = message(row);
    return (
      ed25519.verify(hexToBytes(row.fromSignature), bytes, hexToBytes(row.from)) &&
      ed25519.verify(hexToBytes(row.toSignature), bytes, hexToBytes(row.to))
    );
  } catch {
    return false;
  }
}

/**
 * Her chain from the key a receiver paired with, the same in any order and however often a record
 * arrives. Records that do not verify are passed over; a key that names two successors ends the
 * chain there; a record that would loop back to a key already on the chain is passed over.
 */
export function foldRotations(rows: readonly RotationRow[], paired: string): RotationChain {
  const valid = rows.filter(verifyRotation);
  const keys = [paired];
  const since = new Map<string, string>();
  let forkedAt: string | null = null;
  for (;;) {
    const at = keys[keys.length - 1]!;
    // Of two records to one key the earlier counts, whichever arrived first.
    const next = new Map<string, RotationRow>();
    for (const row of valid) {
      if (row.from !== at || keys.includes(row.to)) continue;
      const held = next.get(row.to);
      if (held === undefined || Date.parse(row.at) < Date.parse(held.at)) next.set(row.to, row);
    }
    if (next.size === 0) break;
    if (next.size > 1) {
      forkedAt = [...next.values()].reduce((a, b) => (Date.parse(b.at) < Date.parse(a.at) ? b : a)).at;
      break;
    }
    const [row] = [...next.values()];
    keys.push(row!.to);
    since.set(row!.to, row!.at);
  }
  return { keys, since, current: keys[keys.length - 1]!, forked: forkedAt !== null, forkedAt };
}

/**
 * Whether a row signed by `signer` and stamped `at` is hers under the chain: signed by the key in
 * force, or by an earlier key no later than the rotation that retired it, or by the key a fork
 * stopped at no later than the fork. A row an old key signed
 * after it was retired is not, since anyone holding the old key could still sign.
 */
export function signedInChain(chain: RotationChain, signer: string, at: string): boolean {
  const index = chain.keys.indexOf(signer);
  if (index === -1) return false;
  const last = index === chain.keys.length - 1;
  if (last && chain.forkedAt === null) return true;
  const retiredAt = Date.parse(last ? chain.forkedAt! : chain.since.get(chain.keys[index + 1]!)!);
  const stamped = Date.parse(at);
  return Number.isFinite(stamped) && Number.isFinite(retiredAt) && stamped <= retiredAt;
}
