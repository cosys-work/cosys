/**
 * Rows that prove who wrote them: signed when written, checked when read. The format is the one the
 * command-line starter keeps, so rows from here can travel over `@cosys/peer`.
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
const latest = (rows: readonly Row[]): string | null =>
  rows.reduce<string | null>((last, { id }) => (last === null || id > last ? id : last), null);

/** Declares an app's kinds of row, each named `app:something`, and gives the way to write and read them. */
export function defineRows<const K extends Record<string, z.ZodType>>(app: string, kinds: K) {
  type Name = keyof K & string;
  const bodies = new Map<string, { app: string; body: z.ZodType }>([[RETRACT, { app: 'cosy', body: z.object({}) }]]);
  for (const [name, body] of Object.entries(kinds)) bodies.set(name, { app, body });
  registerKinds(app, Object.fromEntries(Object.keys(kinds).map((name) => [name, { travels: true }])));
  registerKinds('cosy', { [RETRACT]: { travels: true } });

  const signed = (of: string, row: Row, prev: string | null, body: unknown) =>
    signedRowMessage(`${of}/1`, row, [row.supersedesId, row.targetId, prev, body]);

  /** A new row after the ones in `held`. The caller keeps it. */
  function make(author: Author, held: readonly Row[], kind: string, input: unknown, change: Change = {}): Row {
    const known = bodies.get(kind);
    if (!known) throw new Error(`no kind called ${kind}`);
    const body = known.body.parse(input);
    const old = change.replaces ?? change.takesBack;
    if (old !== undefined && held.find(({ id }) => id === old)?.deviceId !== author.key)
      throw new Error('only the author of a row can replace it or take it back');
    const own = latest(held.filter(({ deviceId }) => deviceId === author.key));
    const others = latest(held.filter(({ deviceId }) => deviceId !== author.key));
    const now = isoWithOffset();
    const row: Row = {
      // Ids only move forward, even when the clock steps back: a peer asks for the rows after the last
      // id it holds, so a row with an earlier one would never be sent.
      id: ulid(nextRowTime({ now: Date.now(), own, others })),
      kind, occurredAt: now, recordedAt: now, deviceId: author.key, source: 'manual',
      supersedesId: change.replaces ?? null, targetId: change.takesBack ?? null, payload: '',
    };
    const signature = toBase64(sign(signed(known.app, row, own, body), author.seed));
    return { ...row, payload: JSON.stringify({ body, prev: own, signature }) };
  }

  /** Whether a row makes sense and its named author signed it. */
  function isGenuine(row: Row): boolean {
    const known = bodies.get(row.kind);
    if (!known) return false;
    try {
      const { body, prev, signature } = JSON.parse(row.payload);
      return (
        (prev === null || (typeof prev === 'string' && prev < row.id)) &&
        known.body.safeParse(body).success &&
        verifySignature(fromBase64(signature), signed(known.app, row, prev, body), hexToBytes(row.deviceId))
      );
    } catch {
      return false;
    }
  }

  /** What stands now: nothing that its own author has since replaced or taken back. */
  function current<N extends Name>(held: readonly Row[], kind: N): Written<z.output<K[N]>>[] {
    const gone = new Set<string>();
    for (const row of held) {
      if (row.kind === kind && row.supersedesId) gone.add(`${row.deviceId} ${row.supersedesId}`);
      if (row.kind === RETRACT && row.targetId) gone.add(`${row.deviceId} ${row.targetId}`);
    }
    return held
      .filter((row) => row.kind === kind && !gone.has(`${row.deviceId} ${row.id}`))
      .map((row) => ({ id: row.id, by: row.deviceId, body: JSON.parse(row.payload).body }));
  }

  return {
    make: <N extends Name>(author: Author, held: readonly Row[], kind: N, body: z.input<K[N]>, change?: Change): Row =>
      make(author, held, kind, body, change),
    retract: (author: Author, held: readonly Row[], id: string): Row => make(author, held, RETRACT, {}, { takesBack: id }),
    isGenuine,
    current,
  };
}
