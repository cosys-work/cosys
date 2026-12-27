/**
 * Peer review with no server and no journal website. A paper, its reports and the decision are rows
 * that their authors sign, so a report can be checked whoever passes it on. Three kinds of reviewer
 * take part: local ones the paper's author invites, ones an organization vouches for, and anyone who
 * joins an open review.
 */
import { bytesToHex, generateSigningKey, hexToBytes, sign, signingPublicKey, verifySignature } from '@cosys/crypto';
import { fromBase64, toBase64 } from '@cosys/crypto/base64';
import { ulid } from '@cosys/crypto/ulid';
import { createMemoryStore, identityFromSeed, type DeviceIdentity, type SyncEntry } from '@cosys/peer';
import { registerKinds } from '@cosys/record/kinds';
import { signedRowMessage } from '@cosys/record/signed';
import { isoWithOffset } from '@cosys/record/time';
import { nextRowTime } from '@cosys/record/timeline';

/** What each kind of row says. */
export interface Bodies {
  /** `sha256` names the exact manuscript. A new version supersedes the row of the last one. */
  'review:paper': { title: string; sha256: string };
  /** The author invites a local reviewer, by key. */
  'review:invite': { paper: string; reviewer: string };
  /** The author opens the paper to anyone. */
  'review:open': { paper: string };
  /** An organization says a key belongs to one of its reviewers. */
  'review:member': { reviewer: string };
  'review:report': { paper: string; advice: 'accept' | 'revise' | 'reject'; text: string };
  /** An organization decides, naming every report it read. */
  'review:decision': { paper: string; outcome: 'accepted' | 'declined'; read: string[] };
  /** Notes towards a report. They never leave the device. */
  'review:draft': { text: string };
}
type Kind = keyof Bodies;

/** The same shapes as a check, since a signed row can still hold nonsense: a list means one of these. */
const SHAPES: Record<Kind, Record<string, 'text' | 'ids' | readonly string[]>> = {
  'review:paper': { title: 'text', sha256: 'text' },
  'review:invite': { paper: 'text', reviewer: 'text' },
  'review:open': { paper: 'text' },
  'review:member': { reviewer: 'text' },
  'review:report': { paper: 'text', advice: ['accept', 'revise', 'reject'], text: 'text' },
  'review:decision': { paper: 'text', outcome: ['accepted', 'declined'], read: 'ids' },
  'review:draft': { text: 'text' },
};
function hasShape(kind: string, body: Record<string, unknown>): boolean {
  const shape = Object.hasOwn(SHAPES, kind) ? SHAPES[kind as Kind] : null;
  if (!shape) return false;
  return Object.entries(shape).every(([field, wanted]) => {
    const value = body[field];
    if (wanted === 'ids') return Array.isArray(value) && value.every((id) => typeof id === 'string');
    return typeof value === 'string' && (wanted === 'text' || wanted.includes(value));
  });
}

registerKinds('review', {
  'review:paper': { travels: true },
  'review:invite': { travels: true },
  'review:open': { travels: true },
  'review:member': { travels: true },
  'review:report': { travels: true },
  'review:decision': { travels: true },
  'review:draft': { travels: false },
});

export type Store = ReturnType<typeof createMemoryStore>;
export interface Device {
  readonly name: string;
  readonly key: string;
  readonly seed: Uint8Array;
  readonly identity: DeviceIdentity;
  readonly store: Store;
}

/** The device id is the public key, so a row names its author in a way anyone can check. */
export function newDevice(name: string): Device {
  const seed = generateSigningKey(); // keep it in secure storage
  const key = bytesToHex(signingPublicKey(seed));
  return { name, key, seed, identity: identityFromSeed(key, seed), store: createMemoryStore() };
}

const signedBytes = (row: SyncEntry, body: unknown): Uint8Array =>
  signedRowMessage('paper-review/1', row, [row.supersedesId, body]);

const latest = (rows: SyncEntry[]): string | null => rows.map((row) => row.id).sort().at(-1) ?? null;

/** Signs a row and adds it to the device's own store. */
export async function write<K extends Kind>(
  device: Device,
  kind: K,
  body: Bodies[K],
  supersedesId: string | null = null,
  clock = Date.now(),
): Promise<SyncEntry> {
  // Ids must only move forward, even when the clock steps back: a peer asks for the rows after the
  // last id it holds, so a row with an earlier one would never be sent.
  const held = [...device.store.rows.values()];
  const own = latest(held.filter((row) => row.deviceId === device.key));
  const others = latest(held.filter((row) => row.deviceId !== device.key));
  const now = isoWithOffset();
  const row: SyncEntry = {
    id: ulid(nextRowTime({ now: clock, own, others })),
    kind,
    occurredAt: now,
    recordedAt: now,
    deviceId: device.key,
    source: 'manual',
    supersedesId,
    targetId: null,
    payload: '',
    glucoseMgdl: null, // columns the first app needed; other apps leave them null
    aiModelId: null,
    aiSuggestion: null,
  };
  const signature = toBase64(sign(signedBytes(row, body), device.seed));
  const signed = { ...row, payload: JSON.stringify({ body, signature }) };
  await device.store.applyRows([signed]);
  return signed;
}

/** Whether a row makes sense and its named author signed it. Ask this of every row that arrives. */
export function isGenuine(row: SyncEntry): boolean {
  try {
    const { body, signature } = JSON.parse(row.payload);
    return (
      hasShape(row.kind, body) &&
      verifySignature(fromBase64(signature), signedBytes(row, body), hexToBytes(row.deviceId))
    );
  } catch {
    return false;
  }
}

const bodyOf = <K extends Kind>(row: SyncEntry): Bodies[K] => JSON.parse(row.payload).body;

/** The rows of one kind that still stand. Only its own author can replace a row. */
function standing(rows: SyncEntry[], kind: Kind): SyncEntry[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const replaced = new Set(
    rows
      .filter((row) => row.supersedesId && byId.get(row.supersedesId)?.deviceId === row.deviceId)
      .map((row) => row.supersedesId),
  );
  return rows.filter((row) => row.kind === kind && !replaced.has(row.id));
}

export type Standing = 'local' | 'open' | `for ${string}`;
export interface Report {
  readonly id: string;
  readonly reviewer: string;
  readonly standing: Standing;
  readonly advice: Bodies['review:report']['advice'];
  readonly text: string;
}
export interface Review {
  readonly title: string;
  readonly reports: readonly Report[];
  readonly decisions: readonly { by: string; outcome: string; read: readonly string[] }[];
}

/**
 * One paper as this device can see it. `paper` is the id of its first version. `societies` are the
 * organizations this reader trusts, by key: the reader gets a society's key from the society, never
 * from the paper.
 */
export function readReview(store: Store, paper: string, societies: ReadonlyMap<string, string>): Review | null {
  const rows = [...store.rows.values()];
  const first = store.rows.get(paper);
  if (first?.kind !== 'review:paper') return null;
  const author = first.deviceId;

  let current = first;
  for (let next: SyncEntry | undefined = first; next; ) {
    current = next;
    // A later id each time, so versions that point at each other cannot go round for ever.
    next = rows.find(
      (row) =>
        row.kind === 'review:paper' &&
        row.supersedesId === current.id &&
        row.deviceId === author &&
        row.id > current.id,
    );
  }

  const invited = new Set(
    standing(rows, 'review:invite')
      .filter((row) => row.deviceId === author && bodyOf<'review:invite'>(row).paper === paper)
      .map((row) => bodyOf<'review:invite'>(row).reviewer),
  );
  const members = new Map(
    standing(rows, 'review:member')
      .filter((row) => societies.has(row.deviceId))
      .map((row) => [bodyOf<'review:member'>(row).reviewer, societies.get(row.deviceId)!]),
  );
  const isOpen = standing(rows, 'review:open').some(
    (row) => row.deviceId === author && bodyOf<'review:open'>(row).paper === paper,
  );
  const standingOf = (reviewer: string): Standing | null => {
    if (reviewer === author) return null; // nobody reviews their own paper
    const society = members.get(reviewer);
    if (society) return `for ${society}`;
    if (invited.has(reviewer)) return 'local';
    return isOpen ? 'open' : null;
  };

  return {
    title: bodyOf<'review:paper'>(current).title,
    reports: standing(rows, 'review:report').flatMap((row) => {
      const { paper: about, advice, text } = bodyOf<'review:report'>(row);
      const as = about === paper ? standingOf(row.deviceId) : null;
      return as ? [{ id: row.id, reviewer: row.deviceId, standing: as, advice, text }] : [];
    }),
    decisions: standing(rows, 'review:decision')
      .filter((row) => societies.has(row.deviceId) && bodyOf<'review:decision'>(row).paper === paper)
      .map((row) => ({ by: societies.get(row.deviceId)!, ...bodyOf<'review:decision'>(row) })),
  };
}
