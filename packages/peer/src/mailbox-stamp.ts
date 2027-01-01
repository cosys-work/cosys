/**
 * **The mailbox's receipt stamp, from a device's side** (TApp's ADR-37 §15 as amended 2027-01-01, call
 * B20). The mailbox service signs a frame's digest with its stamping key and its clock
 * (`@cosys/mailbox`'s `stamp.ts`); the depositor asks for the stamp before it deposits the frame and
 * keeps it beside the frame, and the receiver checks it against the key the service's directory record
 * names. Every row in the frame existed by the stamp's time, whatever the writer's clock said.
 *
 * @module
 */

import { bytesToHex, ed25519, hexToBytes, sha256, utf8 } from './deps.ts';
import { withoutTrailingSlashes } from './server-url.ts';

/** What a stamp's signature covers, before the digest and the time: the service's own. */
export const MAILBOX_STAMP_CONTEXT = 'cosys/mailbox-stamp/v1';

/** One stamp: the frame's digest, the service's time, its key and its signature, all lowercase hex. */
export interface MailboxStamp {
  readonly digest: string;
  readonly at: string;
  readonly key: string;
  readonly signature: string;
}

const hex64 = /^[0-9a-f]{64}$/;
const hex128 = /^[0-9a-f]{128}$/;

/** SHA-256 of a sealed frame, lowercase hex: what a stamp names. */
export function frameDigest(blob: Uint8Array): string {
  return bytesToHex(sha256(blob));
}

/** The bytes a stamp's signature covers. */
export function mailboxStampMessage(digest: string, at: string): Uint8Array {
  return utf8(`${MAILBOX_STAMP_CONTEXT}\n${JSON.stringify([digest, at])}`);
}

/**
 * The time a frame existed by, in milliseconds, when `stamp` is the service's stamp over this frame's
 * digest under one of `keys`, the stamping keys the service's directory record names; null otherwise.
 */
export function mailboxStampTime(stamp: unknown, blob: Uint8Array, keys: readonly string[]): number | null {
  if (typeof stamp !== 'object' || stamp === null) return null;
  const { digest, at, key, signature } = stamp as Record<string, unknown>;
  if (typeof digest !== 'string' || digest !== frameDigest(blob)) return null;
  if (typeof key !== 'string' || !hex64.test(key) || !keys.includes(key)) return null;
  if (typeof at !== 'string' || typeof signature !== 'string' || !hex128.test(signature)) return null;
  const time = Date.parse(at);
  if (Number.isNaN(time)) return null;
  return ed25519.verify(hexToBytes(signature), mailboxStampMessage(digest, at), hexToBytes(key)) ? time : null;
}

/** How long a service that answered "no stamps here" is left unasked: an hour. */
export const STAMP_REFUSAL_REMEMBERED_MS: number = 60 * 60 * 1000;

/**
 * The services that answered `POST /stamp` with 404, and until when each is left unasked. Shared by
 * every `createMailboxStamps` in the process, since a caller may make one per deposit.
 */
const refusedUntil = new Map<string, number>();

/**
 * What `createCouchMailbox`'s `stamp` option calls: `POST <server>/stamp` for one digest. A refusal
 * or a failure answers null, and the frame goes without a stamp.
 *
 * Until its stamping seed is set a service answers 404, and every deposit would ask again. After a
 * 404 this answers null without a request for `rememberMs` (an hour by default), then asks once
 * more, so a service that gains a key is picked up within the hour. Each service is remembered apart.
 * Any other refusal, or a failure, is asked again next time. `now` and `refusals` are for a test.
 */
export function createMailboxStamps(options: {
  readonly server: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly rememberMs?: number;
  readonly now?: () => number;
  readonly refusals?: Map<string, number>;
}): (digest: string) => Promise<MailboxStamp | null> {
  const url = `${withoutTrailingSlashes(options.server)}/stamp`;
  const rememberMs = options.rememberMs ?? STAMP_REFUSAL_REMEMBERED_MS;
  const now = options.now ?? Date.now;
  const refusals = options.refusals ?? refusedUntil;
  return async (digest) => {
    const until = refusals.get(url);
    if (until !== undefined && now() < until) return null;
    refusals.delete(url);
    const doFetch = options.fetch ?? globalThis.fetch;
    try {
      const answer = await doFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ digests: [digest] }),
      });
      if (answer.status === 404) refusals.set(url, now() + rememberMs);
      if (!answer.ok) return null;
      const body = (await answer.json()) as { stamps?: unknown };
      const [stamp] = Array.isArray(body.stamps) ? body.stamps : [];
      return typeof stamp === 'object' && stamp !== null && (stamp as { digest?: unknown }).digest === digest
        ? (stamp as MailboxStamp)
        : null;
    } catch {
      return null;
    }
  };
}
