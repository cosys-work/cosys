import {
  bytesToHex,
  concatBytes,
  hkdfSha256,
  sha256Hex,
  utf8,
  x25519,
} from '../deps.ts';
import type { DirectoryRecord } from '../directory.ts';
import type { SigningKey } from './provisioning.ts';

/**
 * **Who writes to her is hers alone** (the patient app's ADR-16 §2, as amended 2027-01-02).
 *
 * A mailbox belongs to two people, its recipient and one depositor. Her directory record has to say
 * who may deposit, and anybody may read the record; a mailbox has to have a name, and CouchDB answers
 * differently about a name that exists. With keys in either, one peer could learn that another exists.
 *
 * So the two share a **pass**: a secret made from their two identity keys, which each of them can
 * compute alone and nobody else can. It is never stored and never agreed on. Two digests come of it:
 *
 * - **the entry**, which her record lists in place of the depositor's key. The depositor finds its
 *   own, and a guess at somebody else's cannot be checked.
 * - **the name**, which the mailbox's database carries. It does not follow from the entry, so the
 *   record does not say which databases to ask about.
 *
 * The pass goes to the mailbox service with a request for a token, which works out both from it. The
 * service therefore knows who writes to whom, as it did, since it hands the tokens out.
 *
 * The pass is for one direction: her mailbox for him and his for her have different ones.
 */
const PASS_BYTES = 32;

/** One of the two whose mailbox it is, with a secret, and both of their public keys. */
export interface MailboxPair {
  /** Whose mailbox it is. */
  readonly recipient: Uint8Array;
  /** Who writes to it. */
  readonly depositor: Uint8Array;
}

/** The pass for one mailbox, as either of the two computes it. Throws for a key that shares no secret. */
export function mailboxPass(own: SigningKey, pair: MailboxPair): Uint8Array {
  return passOr(own, pair, (error) => {
    throw error;
  });
}

/** The pass, or what `otherwise` gives for a key that shares no secret with anybody. */
function passOr(
  own: SigningKey,
  pair: MailboxPair,
  otherwise: (error: unknown) => Uint8Array,
): Uint8Array {
  const ownHex = bytesToHex(own.publicKey);
  const mine = ownHex === bytesToHex(pair.recipient);
  if (!mine && ownHex !== bytesToHex(pair.depositor))
    throw new TypeError('a mailbox pass is made by one of the two whose mailbox it is');
  const other = mine ? pair.depositor : pair.recipient;
  let secret: Uint8Array;
  try {
    secret = x25519.getSharedSecret(
      x25519.fromEd25519Secret(own.secretKey),
      x25519.fromEd25519Public(other),
    );
  } catch (error) {
    return otherwise(error);
  }
  return derived(secret, 'tapp-mailbox-pass/v1', pair);
}

/** A pass that only `own` can make, for a mailbox that cannot be shared. */
const passAlone = (own: SigningKey, pair: MailboxPair): Uint8Array =>
  derived(own.secretKey, 'tapp-mailbox-alone/v1', pair);

const derived = (secret: Uint8Array, label: string, pair: MailboxPair): Uint8Array =>
  hkdfSha256(secret, utf8(label), concatBytes([pair.recipient, pair.depositor]), PASS_BYTES);

/** What a record lists for one depositor. `@cosys/mailbox` computes the same (`depositorEntry`). */
export function depositorEntry(depositor: Uint8Array, pass: Uint8Array): string {
  return sha256Hex(utf8(`tapp-mailbox-entry/v1\n${bytesToHex(depositor)}\n${bytesToHex(pass)}`));
}

/** How a mailbox is named after its recipient. `@cosys/mailbox` computes the same (`pairName`). */
export function pairName(pass: Uint8Array): string {
  return sha256Hex(utf8(`tapp-mailbox-name/v1\n${bytesToHex(pass)}`));
}

/** The entries `own` lists for these depositors, by key in hex. A key that is no point is left out. */
export function depositorEntries(own: SigningKey, depositors: readonly string[]): string[] {
  return depositors.flatMap((hex) => {
    const entry = entryFor(own, own.publicKey, hex);
    return entry === null ? [] : [entry];
  });
}

function entryFor(own: SigningKey, recipient: Uint8Array, depositorHex: string): string | null {
  const bytes = depositorHex.match(/^[0-9a-f]{64}$/) ? depositorHex.match(/../g) : null;
  if (bytes === null) return null;
  const depositor = Uint8Array.from(bytes, (byte) => Number.parseInt(byte, 16));
  try {
    return depositorEntry(depositor, mailboxPass(own, { recipient, depositor }));
  } catch {
    return null;
  }
}

/** Whether this record lets `own` deposit: it lists the entry only the two of them can make. */
export function listsDepositor(own: SigningKey, record: DirectoryRecord): boolean {
  const key = record.identity.match(/../g) ?? [];
  const recipient = Uint8Array.from(key, (byte) => Number.parseInt(byte, 16));
  const entry = entryFor(own, recipient, bytesToHex(own.publicKey));
  return entry !== null && record.deposits.includes(entry);
}

/**
 * The scope of the mailbox these two share, for `createCouchMailbox` and a token (`MailboxScope`).
 *
 * A few keys can sign and still share no secret with anybody. Whoever sends one may not stop a run
 * that has other people's mailboxes to read, so the scope is then of a mailbox that only `own` could
 * name: nothing is ever in it, and no record lists an entry for it.
 */
export function pairScope(
  own: SigningKey,
  pair: MailboxPair,
): { readonly kind: 'peer'; readonly peerKey: Uint8Array; readonly pass: Uint8Array } {
  return { kind: 'peer', peerKey: pair.depositor, pass: passOr(own, pair, () => passAlone(own, pair)) };
}
