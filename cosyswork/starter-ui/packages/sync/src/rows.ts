/**
 * Rows that prove who wrote them: signed when written, and checked when read or received, so they can be
 * believed whoever passes them on. Each names its author's row before it, so when somebody holds one
 * back, the next one shows it. The format is the one the command-line starter keeps.
 */
import type { Row } from '@app/contract';
import { hexToBytes, sign, verifySignature } from '@cosys/crypto';
import { fromBase64, toBase64 } from '@cosys/crypto/base64';
import { ulid } from '@cosys/crypto/ulid';
import { registerKinds } from '@cosys/record/kinds';
import { signedRowMessage } from '@cosys/record/signed';
import { isoWithOffset } from '@cosys/record/time';
import { nextRowTime } from '@cosys/record/timeline';
import { z } from 'zod';

export interface Kind {
  readonly body: z.ZodType;
  /** False for a row that must never leave the device it was written on. */
  readonly travels: boolean;
}
export interface Written<Body> {
  readonly id: string;
  /** The author's key. */
  readonly by: string;
  readonly body: Body;
}
export interface Author {
  readonly key: string;
  readonly seed: Uint8Array;
}
export interface Change {
  /** The row this one replaces, or takes back. Only its own author can do either. */
  readonly replaces?: string;
  readonly takesBack?: string;
}

const RETRACT = 'cosy:retract';
const known = new Map<string, { app: string; kind: Kind }>();
const signed = (app: string, row: Row, prev: string | null | undefined, body: unknown) =>
  signedRowMessage(`${app}/1`, row, [row.supersedesId, row.targetId, prev ?? null, body]);
const latest = (rows: readonly Row[]): string | null =>
  rows.reduce<string | null>((last, { id }) => (last === null || id > last ? id : last), null);

/** The row before this one that a row names, null for a first one, and undefined for one that does not travel. */
export const previous = (row: Row): string | null | undefined => JSON.parse(row.payload).prev;

/** A new row after the ones in `held`. The caller keeps it. */
function make(author: Author, held: readonly Row[], name: string, input: unknown, change: Change = {}): Row {
  const found = known.get(name);
  if (!found) throw new Error(`no kind called ${name}`);
  const body = found.kind.body.parse(input);
  const old = change.replaces ?? change.takesBack;
  if (old !== undefined && held.find(({ id }) => id === old)?.deviceId !== author.key)
    throw new Error('only the author of a row can replace it or take it back');
  const own = held.filter(({ deviceId }) => deviceId === author.key);
  const others = held.filter(({ deviceId }) => deviceId !== author.key);
  // A row that stays here leaves no trace in the ones that travel.
  const prev = found.kind.travels ? latest(own.filter((row) => previous(row) !== undefined)) : undefined;
  const now = isoWithOffset();
  const row: Row = {
    // Ids only move forward, even when the clock steps back: a peer asks for the rows after the last
    // id it holds, so a row with an earlier one would never be sent.
    id: ulid(nextRowTime({ now: Date.now(), own: latest(own), others: latest(others) })),
    kind: name, occurredAt: now, recordedAt: now, deviceId: author.key, source: 'manual',
    supersedesId: change.replaces ?? null, targetId: change.takesBack ?? null, payload: '',
  };
  const signature = toBase64(sign(signed(found.app, row, prev, body), author.seed));
  return { ...row, payload: JSON.stringify({ body, prev, signature }) };
}

/** Whether a row makes sense and its named author signed it. Asked of every row that arrives. */
export function isGenuine(row: Row): boolean {
  const found = known.get(row.kind);
  if (!found) return false;
  try {
    const { body, prev, signature } = JSON.parse(row.payload);
    const follows = found.kind.travels ? prev === null || (typeof prev === 'string' && prev < row.id) : prev === undefined;
    return (
      follows &&
      found.kind.body.safeParse(body).success &&
      verifySignature(fromBase64(signature), signed(found.app, row, prev, body), hexToBytes(row.deviceId))
    );
  } catch {
    return false;
  }
}

/** Declares an app's kinds of row, each named `app:something`, and gives the way to write and read them. */
export function defineRows<const K extends Record<string, Kind>>(app: string, kinds: K) {
  type Name = keyof K & string;
  type Body<N extends Name> = z.output<K[N]['body']>;
  for (const [name, kind] of Object.entries(kinds)) known.set(name, { app, kind });
  registerKinds(app, Object.fromEntries(Object.entries(kinds).map(([name, { travels }]) => [name, { travels }])));
  return {
    make: <N extends Name>(author: Author, held: readonly Row[], kind: N, body: z.input<K[N]['body']>, change?: Change): Row =>
      make(author, held, kind, body, change),
    /** What stands now: nothing that its own author has since replaced or taken back. */
    current<N extends Name>(held: readonly Row[], kind: N): Written<Body<N>>[] {
      const gone = new Set<string>();
      for (const row of held) {
        if (row.kind === kind && row.supersedesId) gone.add(`${row.deviceId} ${row.supersedesId}`);
        if (row.kind === RETRACT && row.targetId) gone.add(`${row.deviceId} ${row.targetId}`);
      }
      return held
        .filter((row) => row.kind === kind && !gone.has(`${row.deviceId} ${row.id}`))
        .map((row) => ({ id: row.id, by: row.deviceId, body: JSON.parse(row.payload).body }));
    },
  };
}

/** Takes back one of the author's own rows. It is hidden everywhere the retraction reaches. */
export const retract = (author: Author, held: readonly Row[], id: string): Row => make(author, held, RETRACT, {}, { takesBack: id });

/** How to reach a device. Given only to the people it is paired with, and never passed on. */
export const cards = defineRows('cosy', {
  [RETRACT]: { travels: true, body: z.object({}) },
  'cosy:card': {
    travels: false,
    body: z.object({
      name: z.string().min(1).max(60),
      /** Where it answers on its own network. Empty for a phone, which only dials. */
      urls: z.array(z.url({ protocol: /^wss?$/ }).max(300)).max(4),
      /** The relay it waits at and gets its mail from. */
      relay: z.url({ protocol: /^wss?$/ }).max(300).nullable(),
      /** What its mail is sealed to. */
      mailboxKey: z.string(),
      certificate: z.string(),
    }),
  },
});
export type Card = ReturnType<typeof cards.current<'cosy:card'>>[number]['body'];
