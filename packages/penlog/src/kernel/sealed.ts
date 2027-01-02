/**
 * A log whose records can be redacted. Each record's instance data, its entity and its
 * body, is sealed under a key of its own; the key is in a vault and the sealed record is in the log.
 * What MACER says of the record stays readable: its concept, author, stamp and refs.
 *
 * A key belongs to someone. Moving it is a record that names its next owner. It ends the reading of
 * everyone who had the key, until the next owner hands it out again, so the vault keeps a key under the
 * step that gave it. A redaction is the move to the null group, which nobody is in. The move is added,
 * the key is destroyed, and nothing is taken out of the log: whoever knew that the record exists still
 * does, and learns that it was moved or redacted.
 *
 * Content is opened in memory only. Tiles, and all that leaves the device, hold it sealed.
 *
 * @module
 */

import { CBOR } from '@cosys/cbor';
import {
  bytesToHex,
  DecryptionError,
  hexToBytes,
  KEY_BYTES,
  NONCE_BYTES,
  open as unseal,
  randomKey,
  seal,
  sha256Hex,
} from '@cosys/crypto';
import { toBase64 } from '@cosys/crypto/base64';
import { PenError, type Rec } from '@cosys/meta';
import { canonicalJson, inScan, type Store } from '@cosys/prismql';

import { Cache } from './cache.ts';
import { Copies, joined, lockOf, split, type Leans, type Sought } from './copies.ts';
import { isDiff } from './diff.ts';
import type { Lock, Noted, NoteKind, Notes } from './notes.ts';
import type { Engine } from './engine.ts';
import type { Clue } from './filter.ts';
import { proposed } from './lookup.ts';
import {
  closedRows,
  type Named,
  inRanges,
  mayScan,
  Log,
  type LogScan,
  type Lost,
  MADE_FROM,
  OPEN,
  type Part,
  type Past,
  type Place,
  type Pulled,
  type PullOptions,
  type DoorAnswer,
  type Ranges,
  type Readable,
} from './log.ts';
import { contentBytes, readContent } from './content.ts';
import type { Interest } from './interest.ts';
import type { BackedUp, Backup, Restored } from './backup.ts';
import type { Fitting, Mailbox, Reached, Side, Synced } from './mailbox.ts';
import type { Remote, TileSource } from './remote.ts';
import {
  HEX,
  isSigned,
  isText,
  messageOf,
  signedId,
  type NativeCheck,
  type Signer,
} from './signed.ts';
import {
  bytesOfBase64,
  decodeTile,
  hasWholeText,
  normal,
  packTile,
  plainCopy,
  TileError,
  type Shapes,
  type Tile,
} from './tile.ts';
import { EPOCH } from './members.ts';
import { Together } from './together.ts';
import { STOLEN_KEY, type StolenKeys } from './stolen.ts';
import type { Vault } from './vault.ts';
import {
  baseOf,
  WHOLE_VERSION,
  WHOLE_OF,
  Wholes,
  type AsWritten,
  type Copied,
  type Shut,
} from './wholes.ts';

/** The record that moves a key. It points at the record in `moves`, and in `under` at the step it follows. */
export const KEY_MOVE = 'key-move@1';

/** The record that signs a commitment. PrismQL names a commitment by its content, without a signature. */
export const SIGNATURE = 'signature@1';

/** A record before it is sealed. The log's signer is its author, and its id is known once it is signed. */
export type Draft = Omit<Rec, 'id' | 'author'>;

/** What a record is about and what it says: the part that is sealed. */
export type Content = Pick<Rec, 'entity' | 'body'>;

/**
 * What a redaction or a move of keys reached. When `left` is not empty, some content made from those records
 * can still be read.
 */
export interface Moved {
  /** The records whose key was moved now, with those made from them. */
  readonly moved: readonly string[];
  /** Records made from them that this signer could not move, so their content is still there. */
  readonly left: readonly string[];
  /**
   * New records, each with what a version read as that holds only what changed since one of them, so that it can still be read. Hand
   * their keys to whoever reads that version.
   */
  readonly kept: readonly string[];
}

/**
 * What a `SealedLog` is opened with. `engine`, `vault`, `door` and `content` are required, and `kindsOf`
 * gives the last of them.
 */
export interface SealedLogOptions {
  readonly engine: Engine;
  readonly vault: Vault;
  /** Who writes here. Without one the log can be read, pulled and pushed, and not written to. */
  readonly signer?: Signer;
  /**
   * Judges every record before it is written, as `Log`'s door does. Its signature has been
   * checked by then, so what is left is whether that key may write this. It sees a sealed record as
   * a stranger would, with no entity and no content.
   */
  readonly door: (r: Rec) => DoorAnswer;
  /**
   * Reads what a record of this concept holds, and gives back only what it has read: a schema's `parse`, say. It throws for what
   * it does not accept, and gives `null` for a concept it does not know. It is asked before a record is sealed here, and of
   * one that was sent when its key opens it, since until then nobody here can see inside. What it does not read
   * is never written, and never given to a reader.
   *
   * It must read what it gave back as the same again. What a concept holds stays as it is under
   * that name, version and all, so that every device says the same: for another shape, begin `reading@2`.
   */
  readonly content: (concept: string, content: Content) => Content | null;
  /**
   * The concepts whose records are written open: signed, with their entity and body for anyone to read who has the tile.
   * `kindsOf` gives them, from the kinds that say `plain`. A record of any other is encrypted. **An open record can never be
   * redacted**, since there is no key to destroy. It says how records are written here from now on, and nothing of those
   * that are held or arrive: each is read by what it is.
   */
  readonly plain?: ReadonlySet<string>;
  /**
   * The concepts whose records may hold only what changed since the version they replace (`withDiffs`), each with the reader of a whole
   * body. `kindsOf` gives them. Whoever reads the log gets such a record whole. Where the version that it was made of is closed or
   * has not come, it is closed in the same way.
   */
  readonly diffs?: ReadonlyMap<string, (body: unknown) => unknown>;
  /**
   * What to take from others, as `Log`'s. A sealed record hides its entity, so it cannot be asked for by that.
   * The log's own records of keys, signatures and commitments are always taken: an erasure reaches every
   * device, whatever it asks for.
   */
  readonly interest?: Omit<Interest, 'entities'>;
  /**
   * The platform's own Ed25519 check, which can be ten times as fast. It must follow RFC 8032 or be stricter, as OpenSSL is.
   * Only its yes is taken: what it refuses is judged here as without it, so every device still holds the same records.
   */
  readonly nativeCheck?: NativeCheck;
  /** Which fields of a concept's body get a packed column once opened. */
  readonly shapes?: Shapes;
  /** How many bytes to keep in memory of opened tiles, and as many of sealed ones. 64 MB when absent. */
  readonly memory?: number;
  /**
   * A store on this device alone, apart from the log's, for tiles already opened. Without it each start
   * opens every record again, and a search reads every tile. What is in it is encrypted, and its keys are in the
   * vault, so a redaction or a move closes it too. It takes about as much disk as the log. It can be
   * deleted at any time. One program at a time may use it.
   */
  readonly copies?: Engine;
  /**
   * Whether a key may act for an owner: a group, or a person's other key. Every device must answer alike, and once it
   * says yes it must not take that back. Without it an owner acts for itself.
   */
  readonly member?: (who: string, owner: string) => boolean;
  /**
   * Who may report a stolen key. A record by a key that was reported then waits until a report says that it counts, and one that
   * a report refuses is closed. A move of a key that is refused no longer counts, so what a thief redacted opens again once its key
   * is given back, from a backup say (`accept`). Every device of the log needs the same.
   */
  readonly stolen?: StolenKeys;
}

type Obj = Readonly<Record<string, unknown>>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);

const SEALED = '@sealed';
const REDACTED = '@redacted';
const MOVED = '@moved';
const INVALID = '@invalid';
/** Where a record that was written open has its signature. */
const SIGNED = '@signed';
/** Where such a record has a body that is not an object, so that there is a place beside it for the signature. */
const BARE = '@body';
/** In a closed version that holds only what changed: the version it was made of, which is why it is closed. */
const BASE = '@base';
const RESERVED = [SEALED, REDACTED, MOVED, INVALID];
const BY_A_THIEF = 'its key was stolen, and a report refuses it';
const UNREADABLE = "what was sealed is not a record's content";

/** The vault's name for a key that waits to be handed to the owner this step names. */
const waiting = (step: string): string => `to ${step}`;

/**
 * The vault's name for a key that was made before its record. It names the author too: whoever has read a record can
 * seal another under the same key, and redacting that one must not reach this one's key.
 */
const madeFor = (author: string, hash: string): string => `key ${author} ${hash}`;

/** Each key seals one record once, so the nonce need not differ. */
const NONCE = new Uint8Array(NONCE_BYTES);
const OPENED = 64 << 20;
/** A tile with fewer records and fewer bytes than these is as quick to open as to look up. */
const WORTH_A_COPY = 256;
const WORTH_A_COPY_BYTES = 64 << 10;
/** How many keys are made ahead of their records, at most. */
const SPARES = 64;
/** How many tiles are gone through at once, at most. */
const READ_AT_ONCE = 64;

/** A log that is opened this many writes after its last note goes through everything again, which then takes no longer. */
const MOST_SINCE_A_NOTE = 500;
/** A note is made once this many writes came after the last one, and at opening after fewer, as nothing is told of a log's end. */
const NOTED_EACH = 250;
const NOTED_AT_OPENING = 50;
/**
 * Names in the vault: what this log's moves and signatures come to at some point, and two points, that one and another up to
 * which nothing changed it. The crate notes its own under other names.
 */
const STATE = 'js state';
const UP_TO = 'js up to';
type Steps = readonly (readonly [string, readonly string[]])[];
/** What is noted. */
interface State {
  readonly version: 2;
  readonly point: string;
  readonly signed: readonly string[];
  readonly redacted: Steps;
  readonly moved: Steps;
  readonly counted: readonly (readonly [string, number])[];
  readonly named: readonly string[];
  readonly undecided: readonly string[];
  readonly coming?: readonly Coming[];
}
/** Records that a key was about to be put away for, and at how many openings that was still so. */
type Coming = readonly [records: readonly string[], openings: number];

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Bound into the seal, so that the sealed content cannot be passed off as another record's. */
const about = (r: Omit<Draft, 'entity' | 'body'> & { author: string }): Uint8Array =>
  messageOf('penlog-seal/1', r);

interface Envelope {
  readonly content: Uint8Array;
  /** The hash of the key. It lets a wrong key be told from the right one, and no two keys fit. */
  readonly key: string;
}

function envelopeOf(body: unknown): Envelope | null {
  if (!isObj(body)) return null;
  const { [SEALED]: text, key } = body;
  const content = bytesOfBase64(text);
  return content && typeof key === 'string' && HEX.test(key) ? { content, key } : null;
}

/** The hash of the key of a stored record, or `null` when it is not sealed. */
const keyIn = (body: unknown): string | null =>
  isObj(body) && typeof body[SEALED] === 'string' && typeof body['key'] === 'string'
    ? body['key']
    : null;

/** What a record's envelope says, read in place in its tile. */
function envelopeIn(tile: Tile, at: number): Envelope | null {
  const content = tile.bytes(SEALED, at);
  const key = content && tile.bytes('key', at);
  return content && key?.length === KEY_BYTES ? { content, key: bytesToHex(key) } : null;
}

interface Move {
  readonly id: string;
  readonly author: string;
  readonly record: string;
  readonly under: string;
  readonly to: string | null;
}

function moveOf(r: Rec): Move | null {
  const [a, b, ...more] = r.refs;
  if (a?.role !== 'moves' || b?.role !== 'under' || more.length > 0 || !isObj(r.body)) return null;
  const { to } = r.body;
  return to === null || (typeof to === 'string' && isText(to))
    ? { id: r.id, author: r.author, record: a.target, under: b.target, to }
    : null;
}

/** Whether a stored body is one that was written open. */
const isWrittenOpen = (body: unknown): body is Obj => isObj(body) && Object.hasOwn(body, SIGNED);

/** The body that was given, of a record written open; `null` when no such record is stored in this form. */
function openBody(stored: Obj): { readonly body: unknown } | null {
  const { [SIGNED]: _, ...fields } = stored;
  if (Object.hasOwn(fields, BARE)) {
    const { [BARE]: body, ...more } = fields;
    // An object has one form and not two, so one record never has two ids.
    return isObj(body) || Object.keys(more).length > 0 ? null : { body };
  }
  return RESERVED.some((f) => Object.hasOwn(fields, f)) ? null : { body: fields };
}

/** How the body of a record is stored that is written open, before it is signed. */
function storedOpen(body: unknown): Obj {
  // Only here: a sealed record may have a field with one of these names, and some were written before there were open ones.
  const taken = [SIGNED, BARE].find((f) => isObj(body) && Object.hasOwn(body, f));
  if (taken)
    throw new PenError(`${taken} is not a name for a field of a record that is written open`);
  return isObj(body) ? { ...body, [SIGNED]: '' } : { [BARE]: body, [SIGNED]: '' };
}

interface SignedPart {
  readonly message: Uint8Array;
  /** The names in its body once it is signed, or `null` when they are its writer's own. */
  readonly fields: string | null;
  /** The name that its signature has there. */
  readonly at: string;
}

/** What the author of a record, a move or a signature signs; `null` when it is none of them. */
function signedPart(r: Omit<Rec, 'id'>): SignedPart | null {
  if (![r.concept, ...r.refs.flatMap((x) => [x.role, x.target])].every(isText)) return null;
  const at = 'signature';
  if (r.concept === KEY_MOVE) {
    const move = moveOf({ ...r, id: '' });
    if (!move) return null;
    const to = CBOR.Array();
    if (move.to !== null) to.add(CBOR.String(move.to));
    return { message: messageOf('penlog-move/1', r, to), fields: 'signature,to', at };
  }
  if (r.concept === SIGNATURE)
    return r.refs.length === 1 && r.refs[0]?.role === 'signs'
      ? { message: messageOf('penlog-signature/1', r), fields: 'signature', at }
      : null;
  if (isWrittenOpen(r.body)) {
    const open = openBody(r.body);
    if (!open || !isText(r.entity) || !hasWholeText(open.body)) return null;
    const text = CBOR.Bytes(encoder.encode(canonicalJson(open.body)));
    // Another label than a sealed record's, so that neither can pass for the other.
    const message = messageOf('penlog-open/1', r, CBOR.String(r.entity), text);
    return { message, fields: null, at: SIGNED };
  }
  const envelope = envelopeOf(r.body);
  return (
    envelope && {
      message: messageOf(
        'penlog-record/1',
        r,
        CBOR.Bytes(envelope.content),
        CBOR.Bytes(hexToBytes(envelope.key)),
      ),
      fields: `${SEALED},key,signature`,
      at,
    }
  );
}

const NOT_SEALED: ReadonlySet<string> = new Set([...OPEN, KEY_MOVE, SIGNATURE]);

/** Whether a tile came from a sealed log; `null` when it holds only what every log keeps open. */
export function isSealed(tile: Tile): boolean | null {
  if (OPEN.has(tile.concept)) return null;
  if (NOT_SEALED.has(tile.concept)) return true;
  return envelopeIn(tile, 0) !== null || isWrittenOpen(tile.record(0).body);
}

const ownToo = (x: Interest): Interest => ({
  ...x,
  concepts: [...(x.concepts ?? []), ...NOT_SEALED, STOLEN_KEY, WHOLE_VERSION],
});

/**
 * A sealed log is also read in Rust, whose text cannot hold half a character. Devices that
 * judged such a record differently would hold different logs.
 */
const HALVED = 'its body holds half a character';

const FORGED = 'its author did not sign it';

/** Why a record is not what its author signed, or `null`. */
function malformed(r: Rec, native?: NativeCheck): string | null {
  if (!HEX.test(r.author)) return 'its author is not a public key';
  if (OPEN.has(r.concept)) {
    const { id, concept, author, stamp, entity, refs, body } = r;
    if (!hasWholeText(body)) return HALVED;
    const text = canonicalJson({ concept, author, stamp, entity, refs, body });
    return id === sha256Hex(encoder.encode(text)) ? null : 'its id is not the hash of its content';
  }
  const written = isWrittenOpen(r.body);
  if (r.entity !== '' && (NOT_SEALED.has(r.concept) || !written)) return 'its entity is not sealed';
  const part = signedPart(r);
  if (!part && written && !NOT_SEALED.has(r.concept))
    return 'it was not written open in the form for that';
  const named = isObj(r.body) ? Object.keys(r.body).sort().join() : null;
  if (!part || !isObj(r.body) || (part.fields !== null && named !== part.fields))
    return r.concept === KEY_MOVE
      ? 'a move names one record, one step and one owner'
      : r.concept === SIGNATURE
        ? 'a signature names one record'
        : 'it is not sealed';
  const signature = bytesOfBase64(r.body[part.at]);
  if (signature?.length !== 64) return 'it is not signed';
  if (r.id !== signedId(part.message, signature)) return 'its id is not the hash of its content';
  return isSigned(r.author, part.message, signature, native) ? null : FORGED;
}

/** A tile with what can be opened in it opened. Its rows are in the order of the stored tile. */
interface Opened {
  readonly tile: Tile;
  readonly sealed: ReadonlySet<number>;
  readonly redacted: ReadonlySet<number>;
  readonly moved: ReadonlySet<number>;
  readonly invalid: ReadonlySet<number>;
  readonly bytes: Uint8Array;
  /** The records in any tile that its versions were made from, or that one of them waits for. Empty when none was made. */
  readonly from: ReadonlySet<string>;
  /** What a copy of it took from other tiles. */
  readonly leans?: Leans;
}
const NONE: ReadonlySet<never> = new Set<never>();

/** A sealed log with its versions as they were written (`SealedLog.written`). */
export type Written = Pick<
  SealedLog,
  | 'scan'
  | 'partsOf'
  | 'parts'
  | 'lostOf'
  | 'onLost'
  | 'asOf'
  | 'numberAt'
  | 'cameAt'
  | 'touchedSince'
  | 'point'
> & { readonly store: Pick<Required<Store>, 'mark' | 'addedSince'>; readonly wholes: Wholes };

/** Who owns a record's key: the steps that nobody has moved it on from, and the moves to nobody. */
/** One place in a key's history: who owns it since `step`, which `by` signed and which follows `under`. */
interface Step {
  readonly step: string;
  readonly owner: string;
  readonly by: string;
  readonly under: string | null;
}
interface Custody {
  /** The other name that the record's own key may be held under. */
  readonly made: string;
  readonly steps: readonly Step[];
  /** The steps that nothing follows. Two moves made apart leave two. */
  readonly tips: readonly Step[];
  readonly redactions: readonly string[];
  /** A move that is held does not count, since its author is not known to act for the owner. */
  readonly undecided: boolean;
}

/** What a check of the whole log found (`SealedLog.verify`). */
export interface Verified {
  /** The point the log had reached. What came later was not looked at. */
  readonly point: string | null;
  /** How many were checked. One that lies in two tiles counts twice. */
  readonly records: number;
  /** Those that are not what their author signed, and why. */
  readonly refused: readonly { readonly id: string; readonly why: string }[];
}

/**
 * What is known here of one record (`SealedLog.explain`). The `state` is a code that stays as it is, and `says` tells the
 * same in English. Only `unknown` and `invalid` can be somebody's mistake: what is awaited may still come.
 */
export type Explained = {
  readonly id: string;
  readonly says: string;
  /** For a version that holds only what changed and is closed: the version it was made of, which is why. */
  readonly base?: string;
} & (
  | { readonly state: 'open' }
  /** Its key has not come. */
  | { readonly state: 'sealed'; readonly author: string }
  /** Its key belongs to others now, and has not been given to this device. */
  | { readonly state: 'moved'; readonly to: readonly string[] }
  /** Its key was destroyed. Nobody can read it again. */
  | {
      readonly state: 'redacted';
      readonly by: readonly { readonly author: string; readonly stamp: number }[];
    }
  /** It was opened, and does not hold what its concept does. A later version of the app may know better. */
  | { readonly state: 'invalid'; readonly why: string }
  /** A commitment whose author's signature has not come, so it does not count. */
  | { readonly state: 'unsigned'; readonly author: string }
  /** Records held here point at it, and it has not come. */
  | { readonly state: 'awaited'; readonly namedBy: readonly string[] }
  /** The door did not allow it yet when it came. */
  | { readonly state: 'waiting' }
  /** It was turned away since the log was opened. */
  | { readonly state: 'refused'; readonly why: string }
  | { readonly state: 'unknown' }
);

/** The tiles that hold sealed records, without the log's own of keys, signatures and commitments. */
async function* asStored(parts: AsyncIterable<Part>): AsyncGenerator<Part> {
  for await (const part of parts) if (!NOT_SEALED.has(part.tile.concept)) yield part;
}

/** How many records that were turned away are remembered. */
const TURNED = 1000;

/** The first note of a copy, led by the rows that were redacted. The same bytes give the same note. */
const partedNotes = new WeakMap<Uint8Array, { redacted: ReadonlySet<number>; note: Uint8Array }>();
function parted(first: Uint8Array): { redacted: ReadonlySet<number>; note: Uint8Array } {
  let out = partedNotes.get(first);
  if (!out) {
    const [rows, note] = split(first) as [Uint8Array, Uint8Array];
    out = { redacted: new Set(JSON.parse(decoder.decode(rows)) as number[]), note };
    partedNotes.set(first, out);
  }
  return out;
}

/** The notes of a tile that has no copy, for the rows that were asked for. */
interface Loose {
  readonly asked: readonly number[];
  readonly noted: Noted;
  readonly notes: readonly Uint8Array[];
}

/**
 * A log whose records are each encrypted under a key of their own and signed, so that one can be redacted and
 * the log still holds together. `PenLog.open` makes one when it is given a vault.
 */
export class SealedLog implements Readable {
  readonly sealed = true as const;
  private readonly log: Log;
  private readonly vault: Vault;
  private readonly shapes: Shapes;
  /** What the door says of a record whose form is right. */
  private readonly mayWrite: (r: Rec) => DoorAnswer;
  private readonly member: (who: string, owner: string) => boolean;
  private readonly signer: Signer | undefined;
  private readonly nativeCheck: NativeCheck | undefined;
  private readonly content: SealedLogOptions['content'];
  private readonly plain: ReadonlySet<string>;
  /** Ids signed here a moment ago, whose signatures need no second look. */
  private readonly mine = new Set<string>();
  /** The commitments that their authors signed, each as `<author> <id>`. */
  private readonly signed = new Set<string>();
  /** The records known to be redacted here, each with the moves that did it. */
  private readonly redacted = new Map<string, readonly string[]>();
  /** The records whose key has moved, each with the steps that its owners hold it under now. */
  private readonly moved = new Map<string, readonly string[]>();
  /** How many moves of each record's key count, to nobody too, and of all together. */
  private readonly counted = new Map<string, number>();
  private moves = 0;
  /** Every record that a held move names, itself held or not. Only these can have another owner than their author. */
  private readonly named = new Set<string>();
  /** Those with a move that `member` may still come to count, which are looked at each time. */
  private readonly undecided = new Set<string>();
  /** The number of the last write that all of this was worked out from. */
  private at = 0;
  /** The point of the state that the vault has a note of, the write that its notes reach, and whether anything was learned since. */
  private noted: { state: string | null; at: number; learned: boolean } = {
    state: null,
    at: 0,
    learned: false,
  };
  private readonly opened: Cache<Opened>;
  /** Notes of tiles that have no copy, as they are until something is closed or a key comes. */
  private readonly loose: Cache<Loose>;
  private readonly memory: number;
  private readonly copies: Copies | undefined;
  /** Records closed since the copies were last gone through. While there are any, no copy is read. */
  private readonly doubt = new Set<string>();
  private readonly copying = new Set<string>();
  private readonly wholes: Wholes;
  /** Versions that one held here was made of, and that were not held when it was looked for. */
  private readonly awaited = new Set<string>();
  /** Tiles for `warm` to open, and those it opened, some of which cannot be copied as they are now. */
  private cold: string[] = [];
  private readonly tried = new Set<string>();
  private readonly stolen: StolenKeys | undefined;
  /** The records held here that a report refuses, moves too. */
  private readonly refused = new Set<string>();
  /** Counts the times that what can be read has changed. */
  private epoch = 0;
  private small: Written | undefined;
  private readonly listeners: (() => void)[] = [];
  private readonly watchers = new Set<() => void>();
  /** Records that the door did not take, and why. */
  private readonly turned = new Map<string, DoorAnswer>();
  private last: Promise<unknown> = Promise.resolve();
  /**
   * Lists of records that a write said keys were on their way for, and no later write that they came. Whoever wrote it is
   * putting them away now, or was stopped.
   */
  private coming: Coming[] = [];
  /** Those of this program, which it names again once it has looked what was written meanwhile. */
  private readonly putting: (readonly string[])[] = [];
  /** The writes that named keys and are its own, and whether each said that one was coming or came. */
  private readonly told = new Map<number, boolean>();
  /** Keys that the vault holds already, for records to come. They are not known again after a restart. */
  private readonly spares: Uint8Array[] = [];
  /** How many keys were used since the log was opened. No more than that are made ahead. */
  private used = 0;
  /** Keys of records written at the same time, kept in one write. */
  private readonly keep = new Together<ReadonlyMap<string, Uint8Array>, undefined>(
    async (given) => {
      await this.vault.put(new Map(given.flatMap((keys) => [...keys])));
      return given.map(() => undefined);
    },
    4096,
  );

  private constructor(o: SealedLogOptions) {
    if (o.interest && (o.interest as Interest).entities)
      throw new PenError('a sealed record hides its entity, so it cannot be asked for by that');
    this.mayWrite = (r) => (o.stolen ? o.stolen.mayWrite(r, o.door) : o.door(r));
    this.log = new Log({
      engine: o.engine,
      // Its bodies are sealed, so nobody could search by them.
      filters: false,
      door: (r) => {
        const wrong = this.mine.has(r.id) ? null : malformed(r, o.nativeCheck);
        const said = wrong ?? this.mayWrite(r);
        this.turned.delete(r.id);
        // Anybody can put an id on something else. That says nothing of the record that has it.
        if (said !== null && (wrong === null || wrong === FORGED)) this.turned.set(r.id, said);
        const [oldest] = this.turned.keys();
        if (this.turned.size > TURNED) this.turned.delete(oldest as string);
        return said;
      },
      ...(o.memory !== undefined && { memory: o.memory }),
      ...(o.interest && { interest: ownToo(o.interest) }),
    });
    this.memory = o.memory ?? OPENED;
    this.opened = new Cache(this.memory);
    this.loose = new Cache(this.memory / 8);
    this.copies = o.copies && new Copies(o.copies, o.vault, this.memory / 8);
    this.signer = o.signer;
    this.nativeCheck = o.nativeCheck;
    this.content = o.content;
    this.plain = o.plain ?? new Set();
    const whole = [...(o.diffs ?? [])].map(([concept, read]) => {
      const plain = (body: unknown) =>
        plainOf({ entity: '', body: read(body) as Rec['body'] }).body;
      return [concept, plain] as const;
    });
    this.wholes = new Wholes(
      (ids) => this.asWritten(ids),
      new Map(whole),
      (versions) => this.copiesOf(versions.filter((r) => this.isGone(baseOf(r)))),
    );
    const own = [...this.plain].find((concept) => NOT_SEALED.has(concept));
    if (own) throw new PenError(`${own} is the log's own, and is stored in one way`);
    this.vault = o.vault;
    this.stolen = o.stolen;
    this.shapes = o.shapes ?? {};
    this.member = o.member ?? ((who, owner) => who === owner);
  }

  /** Opens the log, and finishes any redaction that was cut short. */
  static async open(options: SealedLogOptions): Promise<SealedLog> {
    const log = new SealedLog(options);
    await log.inTurn(async () => {
      const touched = await log.reports(await log.log.scan({ concepts: [STOLEN_KEY] }));
      await log.goOn();
      if (touched.size > 0) await log.learn(await log.custodyOf([...touched]));
      const coming = log.coming.length > 0;
      if (coming) await log.finishComing();
      await log.upToNow();
      if (coming) await log.note(1);
    });
    return log;
  }

  // Writing.

  /**
   * Reads, seals, signs and adds records, all or none, and gives their ids. One of a concept in `plain` is signed and not
   * sealed. The same draft given twice is two records, since each has a key of its own, and one record when it is not
   * sealed. A ref's role and target stay readable, so a target is an
   * id and never a name.
   */
  async append(drafts: readonly Draft[]): Promise<string[]> {
    const own = drafts.find((draft) => draft.concept === WHOLE_VERSION);
    if (own) throw new PenError(`${WHOLE_VERSION} is written by the log alone`);
    const records = await this.sealedOf(drafts);
    // One that is written open twice, word for word, is one record.
    await this.write([...new Map(records.map((r) => [r.id, r])).values()]);
    return records.map((r) => r.id);
  }

  /** These drafts as records to write, with their keys in the vault. */
  private async sealedOf(drafts: readonly Draft[]): Promise<Rec[]> {
    const { author } = this.writer();
    const ready = drafts.map((draft) => {
      const { id: _, entity, body, ...open } = normal({ ...draft, author, id: '' });
      if (NOT_SEALED.has(open.concept))
        throw new PenError(`${open.concept} is not a concept to seal`);
      const read = this.admitted(open.concept, { entity, body });
      return this.plain.has(open.concept)
        ? { open, read, bytes: null }
        : { open, read, bytes: contentBytes(read.entity, read.body) };
    });
    // A key without its record opens nothing. A record without its key could never be read. So the keys are in the
    // vault first, most often since an earlier save.
    const keys = await this.newKeys(ready.filter((r) => r.bytes !== null).length, author);
    let next = 0;
    const stored = ready.map((r) => {
      const { open, read, bytes } = r;
      if (bytes === null) return { ...open, entity: read.entity, body: storedOpen(read.body) };
      const key = keys[next++] as Uint8Array;
      return {
        ...open,
        entity: '',
        body: { [SEALED]: toBase64(seal(key, NONCE, bytes, about(open))), key: sha256Hex(key) },
      };
    });
    return this.sign(stored);
  }

  /** Keys that the vault holds. When the ones made ahead run out it is given more, in one write. */
  private async newKeys(count: number, author: string): Promise<Uint8Array[]> {
    const out = this.spares.splice(-count, count);
    const missing = count - out.length;
    const ahead = Math.min(this.used, SPARES);
    this.used += count;
    if (missing === 0) return out;
    const made = Array.from({ length: missing + ahead }, randomKey);
    const named = new Map(made.map((key) => [madeFor(author, sha256Hex(key)), key]));
    await this.keep.add(named, named.size);
    this.spares.push(...made.splice(missing));
    return [...out, ...made];
  }

  /**
   * The keys held under these names, each given by the step it belongs to. `records` are those whose own key may be
   * among them, with the hash of it.
   */
  private async heldKeys(
    steps: readonly string[],
    records: readonly { readonly id: string; readonly author: string; key: string | null }[],
  ): Promise<Map<string, Uint8Array>> {
    const asked = new Set(steps);
    const own = new Map<string, string>();
    for (const r of records) {
      if (r.key !== null && asked.has(r.id)) own.set(madeFor(r.author, r.key), r.id);
    }
    const held = await this.vault.get([...asked, ...own.keys()]);
    return new Map([...held].map(([name, key]) => [own.get(name) ?? name, key]));
  }

  /** These records with the hash of their keys. */
  private async keysOf(ids: readonly string[]) {
    return (await this.log.scan({ ids })).map((r) => ({
      id: r.id,
      author: r.author,
      key: keyIn(r.body),
    }));
  }

  /** What is sealed, once `content` has read it here as every other device will. */
  private admitted(concept: string, given: Content): Content {
    const textOf = (c: Content): string => {
      const { entity, body } = plainOf(c);
      return canonicalJson({ entity, body });
    };
    // Before anything looks at it, so that what is read is what JSON can hold.
    textOf(given);
    const read = this.read(concept, given);
    if ('why' in read) throw new PenError(`${concept} is refused: ${read.why}`);
    const text = textOf(read);
    const out = JSON.parse(text) as Content;
    const again = this.read(concept, JSON.parse(text) as Content);
    if ('why' in again || textOf(again) !== text)
      throw new PenError(`${concept} is refused: what was read of it does not read the same again`);
    return out;
  }

  private read(concept: string, given: Content): Content | { readonly why: string } {
    try {
      // It is held to the schema of its version when that is read.
      if (concept === WHOLE_VERSION) return plainOf(given);
      const read = this.content(concept, given);
      return read ? plainOf(read) : { why: 'its concept is not known here' };
    } catch (e) {
      return { why: e instanceof Error ? e.message : String(e) };
    }
  }

  private writer(): Signer {
    if (!this.signer) throw new PenError('nobody signs for this log, so it cannot be written to');
    return this.signer;
  }

  private async sign(drafts: readonly Omit<Rec, 'id'>[]): Promise<Rec[]> {
    const { sign } = this.writer();
    const out: Rec[] = [];
    for (const draft of drafts) {
      const part = signedPart(draft);
      if (!part) throw new PenError(`a ${draft.concept} record cannot be signed`);
      const signature = await sign(part.message);
      const body = { ...(draft.body as Obj), [part.at]: toBase64(signature) };
      const r = { ...draft, body, id: signedId(part.message, signature) };
      // Every one is looked at: other devices refuse a tile for one bad signature in it, so a fault in
      // the signer would cost them the good records too, and nobody here would know.
      const why = malformed(r, this.nativeCheck);
      if (why !== null) throw new PenError(`what was signed here is refused: ${why}`);
      out.push(r);
    }
    return out;
  }

  private async write(signed: readonly Rec[], more: readonly Rec[] = []): Promise<void> {
    for (const r of signed) this.mine.add(r.id);
    try {
      await this.log.append([...signed, ...more]);
    } finally {
      for (const r of signed) this.mine.delete(r.id);
    }
    this.tell();
  }

  /**
   * This log as PrismQL's store. PrismQL takes the log itself and finds it. A record is added sealed, through `signs`, and
   * its door reads it as any other. Commitments are stored open and signed beside, and shown once their signature is held,
   * so `append` takes them and nothing else.
   */
  get store(): Store {
    return {
      endsAtRequest: true,
      signs: {
        author: this.signer?.author ?? null,
        add: async (drafts) => {
          const ids = await this.append(drafts);
          const held = new Map((await this.scan({ ids })).map((r) => [r.id, r]));
          return ids.map((id) => {
            const added = held.get(id);
            if (!added) throw new PenError(`${id} was added and is not held`);
            return added;
          });
        },
      },
      append: (records) =>
        this.inTurn(async () => {
          const other = records.find((r) => !OPEN.has(r.concept));
          if (other) throw new PenError(`${other.concept} is added sealed, by \`append\``);
          const { author } = this.writer();
          if (records.some((r) => r.author !== author))
            throw new PenError('a commitment is signed by its own author');
          const signatures = await this.sign(
            records.map((r) => ({
              concept: SIGNATURE,
              author,
              stamp: r.stamp,
              entity: '',
              refs: [{ role: 'signs', target: r.id }],
              body: {},
            })),
          );
          await this.write(signatures, records);
          for (const r of records) this.signed.add(`${author} ${r.id}`);
        }),
      scan: (s) => this.scan(s),
      ...this.changesOf((s) => this.scan(s)),
      onLost: (forget) => this.onLost(forget),
      onChange: (changed) => this.onChange(changed),
    };
  }

  private changesOf(
    scan: (s: LogScan) => Promise<Rec[]>,
  ): Pick<Required<Store>, 'mark' | 'addedSince'> {
    return {
      mark: async () => {
        await this.look();
        return `${await this.log.mark()}.${this.epoch}`;
      },
      addedSince: async (mark) => {
        await this.look();
        const [number = '', epoch] = mark.split('.');
        // What was opened before may be closed now, or the other way round.
        if (Number(epoch) !== this.epoch) return null;
        const ids = await this.log.idsSince(number);
        const came = ids && (await scan({ ids }));
        if (!came) return null;
        // A commitment is shown from its signature on, which may come in a later write than it did.
        const had = new Set(ids);
        const signed = came.flatMap((r) => {
          const target = r.concept === SIGNATURE ? r.refs[0]?.target : undefined;
          return target !== undefined && !had.has(target) ? [target] : [];
        });
        const added =
          signed.length > 0 ? [...came, ...(await scan({ ids: [...new Set(signed)] }))] : came;
        return Number(epoch) === this.epoch ? added : null;
      },
    };
  }

  /**
   * Moves the keys of these records to another owner, or with `null` to nobody, which redacts them.
   * The author owns a record's key at first, and an owner is a public key
   * or the name of a group that `member` knows. From here on the record is closed to whoever is not the
   * new owner, on this device and on each that pulls the move. `handover` gives the keys to send to
   * the new owner, and `handed` destroys them here once the new owner has them.
   *
   * What was made from these records and says so in a `made-from` ref goes with them, where this signer
   * owns it. What someone else owns is named in `left`, and is theirs to move or redact. So is what was written open, which
   * has no key: it stays readable, and to ask for one by its id is an error.
   */
  move(
    ids: readonly string[],
    by: { readonly stamp: number; readonly to: string | null },
  ): Promise<Moved> {
    return this.inTurn(async () => {
      const { author } = this.writer();
      if (await this.log.isBehind(this.at)) await this.upToNow();
      const asked = new Set(ids);
      const made = await this.madeFrom(asked);
      const all = [...asked, ...made];
      const custody = await this.custodyOf(all);
      const keyless = all.filter((id) => !custody.has(id));
      const open = new Set(
        (await this.log.scan({ ids: keyless })).flatMap((r) =>
          !NOT_SEALED.has(r.concept) && isWrittenOpen(r.body) ? [r.id] : [],
        ),
      );
      const moves: Omit<Rec, 'id'>[] = [];
      const left: string[] = [];
      for (const id of [...asked, ...made]) {
        const now = custody.get(id);
        if (!now) {
          if (made.has(id)) {
            if (open.has(id)) left.push(id);
            continue;
          }
          if (open.has(id))
            throw new PenError(
              by.to === null
                ? `${id} was written open, so it cannot be redacted: it has no key to destroy`
                : `${id} was written open, so it has no key to move`,
            );
          throw new PenError(`${id} is not a sealed record held here`);
        }
        if (now.redactions.length > 0) {
          if (by.to === null || made.has(id)) continue;
          throw new PenError(`${id} was redacted, so its key has no owner`);
        }
        if (made.has(id) && now.tips.every((t) => t.owner === by.to)) continue;
        const mine = now.tips.filter((t) => this.member(author, t.owner));
        const steps = mine.map((t) => t.step);
        const held = by.to === null ? null : await this.heldKeys(steps, await this.keysOf([id]));
        const tip = held ? mine.find((t) => held.has(t.step)) : mine[0];
        if (!tip) {
          if (made.has(id)) {
            left.push(id);
            continue;
          }
          // Moved on without it, the key would be lost: every other holder destroys theirs.
          throw new PenError(
            mine.length === 0
              ? `${author} does not own the key of ${id}`
              : `the key of ${id} is not held here, so it cannot be handed on`,
          );
        }
        moves.push(moved(id, tip.step, author, by.stamp, by.to));
      }
      // The fact is written before the key goes, so a power cut between the two leaves work to
      // finish and never a record that cannot be read for no stated reason.
      const gone = moves.map((m) => m.refs[0]?.target as string);
      const whole = await this.wholeBefore(new Set(gone));
      if (moves.length > 0) {
        await this.write([...whole, ...(await this.sign(moves))]);
        await this.upToNow();
        this.tell();
      }
      const kept = whole.flatMap((r) => (r.concept === WHOLE_VERSION ? [r.id] : [])).sort();
      return { moved: gone, left: left.sort(), kept };
    });
  }

  /** Whether what is known now closes a record that could be read. */
  private goes(id: string, c: Custody): boolean {
    if (this.redacted.has(id)) return false;
    if (c.redactions.length > 0) return true;
    return (
      c.steps.length > 1 && this.moved.get(id)?.join() !== stepsOf(c).join() && !this.isMine(c)
    );
  }

  private isMine(c: Custody): boolean {
    const me = this.signer?.author;
    return me !== undefined && c.tips.some((t) => t.owner === me || this.member(me, t.owner));
  }

  private isGone(id: string | undefined): boolean {
    return id !== undefined && (this.redacted.has(id) || this.moved.has(id));
  }

  /**
   * Whether this key may say what a version read as: it acts for who wrote it or for who owns its key, and so may have that version
   * redacted too.
   */
  private speaksFor(key: string, version: Rec, custody?: Custody): boolean {
    const owners = [version.author, ...(custody?.tips ?? []).map((tip) => tip.owner)];
    return owners.some((owner) => key === owner || this.member(key, owner));
  }

  /**
   * What the versions read as that hold only what changed since one of these, written whole, with the moves that give those records
   * to the versions' owners. Those after them lean on them in turn, and so stay readable too. With `own` only of versions that this
   * key wrote: whoever redacts may not have heard of them, and nobody else has to say it.
   */
  private async wholeBefore(going: ReadonlySet<string>, own = false): Promise<Rec[]> {
    const { concepts } = this.wholes;
    const me = this.signer?.author;
    if (me === undefined || concepts.length === 0 || going.size === 0) return [];
    const after = (await this.log.scan({ targets: [...going], concepts })).filter(
      (r) => going.has(baseOf(r) ?? '') && !going.has(r.id) && !(own && r.author !== me),
    );
    if (after.length === 0) return [];
    const custody = await this.custodyOf(after.map((r) => r.id));
    const mine = after.filter((r) => this.speaksFor(me, r, custody.get(r.id)));
    const had = await this.copiesHeld(mine);
    const lacking = mine.flatMap((r) => (had.has(r.id) ? [] : [r.id]));
    const small = [...(await this.asWritten(lacking)).values()].filter(
      (r): r is Rec => 'id' in r && isDiff(r.body),
    );
    const whole = await this.wholes.of(small);
    const drafts = small.flatMap(({ id, entity, stamp, refs: old }) => {
      const made = whole.get(id);
      if (!made || 'why' in made) return [];
      // A door may ask for the epoch, as it did of the version.
      const refs = [WHOLE_OF, MADE_FROM].map((role) => ({ role, target: id }));
      refs.push(...old.filter((x) => x.role === EPOCH));
      return [{ concept: WHOLE_VERSION, entity, stamp, refs, body: made.body }];
    });
    // A door that takes none keeps nobody from redacting.
    const copies = (await this.sealedOf(drafts)).filter((r) => this.mayWrite(r) === null);
    const given = copies.flatMap((r) => {
      const { tips = [] } = custody.get(wholeOf(r)) ?? {};
      const tip = tips.find((t) => t.owner === me) ?? tips.find((t) => this.member(me, t.owner));
      return tip && tip.owner !== me ? [moved(r.id, r.id, me, r.stamp, tip.owner)] : [];
    });
    return [...copies, ...(await this.sign(given))];
  }

  /** The records here that say what one of these versions read as, by someone who may say it. */
  private async copiesHeld(versions: readonly Rec[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (versions.length === 0) return out;
    const of = new Map(versions.map((r) => [r.id, r]));
    const found = await this.log.scan({ targets: [...of.keys()], concepts: [WHOLE_VERSION] });
    if (found.length === 0) return out;
    const custody = await this.custodyOf([...of.keys()]);
    for (const r of found) {
      const id = wholeOf(r);
      const version = of.get(id);
      if (!version || !this.speaksFor(r.author, version, custody.get(id))) continue;
      const list = out.get(id);
      if (list) list.push(r.id);
      else out.set(id, [r.id]);
    }
    return out;
  }

  /** What these versions read as, where a record that can be opened here says so. Of several the one with the first id. */
  private async copiesOf(versions: readonly Rec[]): Promise<Map<string, Copied>> {
    const held = await this.copiesHeld(versions);
    const read = await this.asWritten([...held.values()].flat());
    const out = new Map<string, Copied>();
    for (const { id, entity } of versions)
      for (const at of (held.get(id) ?? []).sort()) {
        const r = read.get(at);
        if (!r || !('id' in r) || r.entity !== entity) continue;
        out.set(id, { id: at, body: r.body });
        break;
      }
    return out;
  }

  /** What was made from these records, and what was made from that in turn. */
  private async madeFrom(ids: ReadonlySet<string>): Promise<Set<string>> {
    const out = new Set<string>();
    for (let next = [...ids]; next.length > 0;) {
      const wanted = new Set(next);
      next = (await this.log.scan({ targets: next })).flatMap((r) =>
        r.refs.some((x) => x.role === MADE_FROM && wanted.has(x.target)) &&
        !ids.has(r.id) &&
        !out.has(r.id)
          ? [r.id]
          : [],
      );
      for (const id of next) out.add(id);
    }
    return out;
  }

  /** Moves the keys to the null group. What was sealed under them cannot be opened again. */
  redact(ids: readonly string[], by: { readonly stamp: number }): Promise<Moved> {
    return this.move(ids, { ...by, to: null });
  }

  /**
   * What became of records that were asked to be erased: those whose key was destroyed, and what `remains`. That is any of them
   * that can still be opened here or is not held, and what was made from one and was not erased with it. `receiptOf` makes a receipt of it.
   */
  erasure(
    ids: readonly string[],
  ): Promise<{ readonly erased: string[]; readonly remains: string[] }> {
    return this.inTurn(async () => {
      if (await this.log.isBehind(this.at)) await this.upToNow();
      const asked = new Set(ids);
      const made = await this.madeFrom(asked);
      const all = [...asked, ...made];
      const marked = all.filter((id) => this.redacted.has(id));
      // Asked of the vault too: a move may count while a key could not be destroyed yet.
      const names = new Map(
        [...(await this.custodyOf(marked))].map(([id, c]) => [
          id,
          [c.made, ...c.steps.flatMap(({ step }) => [step, waiting(step)])],
        ]),
      );
      const held = await this.vault.get([...names.values()].flat());
      const gone = new Set(
        marked.filter((id) => names.get(id)?.every((name) => !held.has(name)) ?? false),
      );
      return {
        erased: [...asked].filter((id) => gone.has(id)).sort(),
        remains: all.filter((id) => !gone.has(id)).sort(),
      };
    });
  }

  /** Packs small tiles into large ones, as `Log.cut` does. */
  cut(concept: string): Promise<void> {
    return this.log.cut(concept);
  }

  // Sharing.

  /** Sends the remote the tiles it may lack, with everything in them sealed. No key is sent. */
  push(remote: Remote): Promise<{ readonly sent: number }> {
    return this.log.push(remote);
  }

  /** This log as a source for another device, as `Log.served` gives it, with everything in it sealed. */
  served(): TileSource & Required<Pick<TileSource, 'since'>> {
    return this.log.served();
  }

  /**
   * Takes the tiles not seen before, the newest first, and destroys the key of every record they redact. What has come can
   * be read while the rest is on its way, and nothing waits for the source but this.
   */
  pull(remote: TileSource, place?: Place, options: PullOptions = {}): Promise<Pulled> {
    return this.pullInShares(remote, place, options, async () => undefined);
  }

  /** `between` is waited for after each share, once what came in it can be read. */
  private async pullInShares(
    remote: TileSource,
    place: Place | undefined,
    options: PullOptions,
    between: () => Promise<void>,
  ): Promise<Pulled> {
    const share = (take: () => Promise<void>): Promise<void> =>
      this.inTurn(async () => {
        // A report of a stolen key that was written here, or by another program, holds back what comes now.
        if (this.stolen) await this.upToNow();
        try {
          await take();
        } finally {
          await this.upToNow();
          this.tell();
        }
      });
    try {
      // A share can arrive while another is taken in.
      let last: Promise<void> = Promise.resolve();
      return await this.log.pullInShares(remote, place, options, (take) => {
        const mine = last.then(() => share(take)).then(between);
        last = mine.catch(() => undefined);
        return mine;
      });
    } finally {
      // Also when nothing came: another program may have written a redaction to the same store.
      await share(async () => undefined);
    }
  }

  /**
   * Brings this log and a mailbox level: takes in the records and keys that the person's other devices left, takes the
   * keys of redacted records out of it, and leaves there what this device has. Safe to repeat, and to stop
   * halfway. **Only for devices that may read all of this log,** since every key that is held goes with its record.
   *
   * Keep the `reached` that it gives and hand it to the next call, which then asks for and sends only what is new. `progress`
   * is told after each share that came in. The newest come first, and their keys with them, so that a new device
   * can show them while the rest is on its way.
   */
  sync(mailbox: Mailbox, reached?: Reached, options: PullOptions = {}): Promise<Synced> {
    return mailbox.level(this.side(), reached, options);
  }

  /**
   * Puts a copy of this log with its keys in `backup`, and takes away the copies there that are older than it keeps. `at` is the
   * time now, in milliseconds. Only what is new is written. Safe to repeat, and to stop halfway.
   *
   * Something that was erased can be got back from older copies for as long as `backup.days` after the next call, so call it
   * each day, or at least when something was erased.
   */
  backUp(backup: Backup, at: number): Promise<BackedUp> {
    return backup.save(this.side(), at);
  }

  /**
   * Takes in the records and keys of a backup, the newest when no time is given. What this log holds already stays. A key that was
   * destroyed here is not taken, unless a report of a stolen key refused the erasure. The key that signs is in no
   * backup, and neither are files that are kept beside the log.
   */
  restore(backup: Backup, at?: number): Promise<Restored> {
    return backup.restore(this.side(), at);
  }

  private side(): Side {
    const { log } = this;
    const recordOf = (r: Rec): string =>
      r.concept === KEY_MOVE ? (moveOf(r) as Move).record : r.id;
    return {
      pull: (source, place, options, between) => this.pullInShares(source, place, options, between),
      fitting: (keys) => this.inTurn(() => this.fitting(keys)),
      putAway: (keys) => this.inTurn(() => this.putAway(keys)),
      gone: (steps) =>
        this.inTurn(async () => {
          const records = new Map((await log.scan({ ids: steps })).map((r) => [r.id, recordOf(r)]));
          const custody = await this.custodyOf([...new Set(records.values())]);
          const gone: string[] = [];
          const unknown: string[] = [];
          for (const step of steps) {
            const id = records.get(step);
            const c = id === undefined ? undefined : custody.get(id);
            if (c && this.placesOf(id as string).includes(step)) continue;
            // Reached from the record, and followed by another move or by a redaction.
            if (c && (c.redactions.length > 0 || c.steps.some((s) => s.step === step)))
              gone.push(step);
            // Its record, or a move before it, is not held yet, and the key may still be good.
            else unknown.push(step);
          }
          return { gone, unknown };
        }),
      closedSteps: async () => {
        await this.look();
        const ids = [...this.redacted.keys(), ...this.moved.keys()];
        // Moves that do not count yet too: a key may have come under one of them.
        const by = await log.scan({ targets: ids, concepts: [KEY_MOVE] });
        return new Set([...ids, ...by.map((r) => r.id)]);
      },
      moves: () => this.moves,
      holdsAll: async (keys) => {
        const steps = [...keys.keys()];
        return (await this.heldKeys(steps, await this.keysOf(steps))).size === steps.length;
      },
      cameSince: async (point) => {
        const from = await log.numberOf(point);
        if (from === null) return null;
        const { at, tiles } = await log.since(from);
        return { tiles, point: await log.pointAt(at) };
      },
      newest: () => log.newest(),
      unsent: (there) => log.unsent(there),
      countOf: async (id) => (await log.tiles([id]))[0]?.count ?? 0,
      bytesOf: (id) => log.bytesOf(id),
      keysIn: async (tiles) => {
        const ids = new Set<string>();
        for (const id of tiles)
          for (const tile of await log.tiles([id]))
            for (const [at, own] of tile.ids.entries())
              ids.add(tile.concept === KEY_MOVE ? recordOf(tile.record(at)) : own);
        return this.keys([...ids]);
      },
      noteSent: (names, sheets) => log.noteSent(names, sheets),
      onSheets: (names) => log.onSheets(names),
    };
  }

  /**
   * The keys held of these records, to hand to a reader over a channel that keeps them secret. Each is
   * named by the step it is held under: the record's id, or that of the move that gave it.
   */
  async keys(ids: readonly string[]): Promise<Map<string, Uint8Array>> {
    await this.look();
    const steps = ids.flatMap((id) => this.placesOf(id));
    return this.heldKeys(steps, await this.keysOf(ids));
  }

  /**
   * The keys of these records that were moved here to another owner and wait to be sent to them. They
   * no longer open anything in this log.
   */
  async handover(ids: readonly string[]): Promise<Map<string, Uint8Array>> {
    await this.look();
    const steps = ids.flatMap((id) => (this.moved.has(id) ? this.placesOf(id) : []));
    const keys = await this.vault.get(steps.map(waiting));
    return new Map(
      steps.flatMap((step) => {
        const key = keys.get(waiting(step));
        return key ? [[step, key] as const] : [];
      }),
    );
  }

  /**
   * Destroys the keys that waited for these records' new owner. Call it once the owner says that they
   * have them: nobody else can give the key back. A later move of the key does the same.
   */
  async handed(ids: readonly string[]): Promise<void> {
    await this.look();
    return this.inTurn(() =>
      this.vault.destroy(ids.flatMap((id) => this.placesOf(id)).map(waiting)),
    );
  }

  /**
   * The records held here that this key signed, in two parts: those that count, and those by a stolen key that no report names
   * yet. Before a key is reported all of its records are in the first. A report names those that count, so give it these.
   */
  async signedBy(
    key: string,
  ): Promise<{ readonly counts: readonly string[]; readonly unsettled: readonly string[] }> {
    await this.look();
    const counts = new Set<string>();
    const unsettled = new Set<string>();
    for (const { id } of await this.log.found())
      for (const tile of await this.log.tiles([id]))
        for (const [at, r] of tile.ids.entries()) {
          if (tile.authors[at] !== key) continue;
          const said = this.stolen?.settled({ id: r, concept: tile.concept, author: key });
          if (said === null) unsettled.add(r);
          else if (said !== 'refused') counts.add(r);
        }
    return { counts: [...counts].sort(), unsettled: [...unsettled].sort() };
  }

  /** The names a record's key may be held under now. */
  private placesOf(id: string): readonly string[] {
    return this.redacted.has(id) ? [] : (this.moved.get(id) ?? [id]);
  }

  /**
   * Takes keys from another holder. One is left out, and named, when its record or the move that gave
   * it is not held here yet, when the key has moved on or was destroyed since, or when the key is not
   * the one the record was sealed under.
   */
  accept(
    keys: ReadonlyMap<string, Uint8Array>,
  ): Promise<{ readonly taken: number; readonly refused: readonly string[] }> {
    return this.inTurn(async () => {
      if (await this.log.isBehind(this.at)) await this.upToNow();
      const { good, refused } = await this.fitting(keys);
      return { taken: (await this.putAway(good)).length, refused };
    });
  }

  /** Those of these keys that open what they are named after, to `putAway`, and the names of the others. */
  private async fitting(
    keys: ReadonlyMap<string, Uint8Array>,
  ): Promise<{ readonly good: Fitting; readonly refused: string[] }> {
    const recordOf = new Map(
      (await this.log.scan({ ids: [...keys.keys()] })).map((r) => [
        r.id,
        r.concept === KEY_MOVE ? (moveOf(r) as Move).record : r.id,
      ]),
    );
    const held = new Map(
      (await this.keysOf([...new Set(recordOf.values())])).map((r) => [r.id, r.key]),
    );
    const good: Fitting = new Map();
    const refused: string[] = [];
    for (const [step, key] of keys) {
      const record = recordOf.get(step);
      if (
        record !== undefined &&
        this.placesOf(record).includes(step) &&
        held.get(record) === sha256Hex(key)
      )
        good.set(step, { record, key });
      else refused.push(step);
    }
    return { good, refused };
  }

  /**
   * Puts these keys in the vault in one write, and names them. One whose record was redacted or moved on since it was
   * found to fit is left out: it was destroyed here, and must not come back.
   */
  private async putAway(keys: Fitting): Promise<string[]> {
    const good = [...keys].filter(([step, { record }]) => this.placesOf(record).includes(step));
    if (good.length === 0) return [];
    const named = new Set(good.map(([, { record }]) => record));
    await this.keepFor([...named], new Map(good.map(([step, { key }]) => [step, key])));
    // What a version read as opens that version.
    const whole = await this.log.scan({ ids: [...named], concepts: [WHOLE_VERSION] });
    this.changed(new Set([...named, ...whole.map(wholeOf)]));
    await this.upToNow();
    this.tell();
    return good.map(([step]) => step);
  }

  /**
   * Puts keys in the vault for these records, and says so in the log before. Another program may redact one of them in between, so
   * `upToNow` has to follow: it destroys that key again, and then says that the others came. Cut short, the next opening does it.
   */
  private async keepFor(
    records: readonly string[],
    keys: ReadonlyMap<string, Uint8Array>,
  ): Promise<void> {
    const names = [...records].sort();
    this.told.set(await this.log.noteKeys(names), true);
    this.putting.push(names);
    await this.vault.put(keys);
  }

  /** Before a read: takes in what another program wrote since, so that what it closed is closed here too, and what it opened open. */
  private async look(): Promise<void> {
    if (!(await this.log.isBehind(this.at))) return;
    await this.inTurn(async () => {
      if (!(await this.log.isBehind(this.at))) return;
      await this.upToNow();
      this.tell();
    });
  }

  /** `catchUp` until nobody else wrote meanwhile, which what was put in the vault until then has to wait for. */
  private async upToNow(): Promise<void> {
    do await this.catchUp();
    while (await this.log.isBehind(this.at));
    while (this.putting[0]) {
      this.told.set(await this.log.noteKeys(this.putting[0]), true);
      this.putting.shift();
    }
  }

  /**
   * Does what programs left that were stopped while they put keys away: destroys again those of records that were closed meanwhile,
   * and says twice that the others came, since a program may still be at it. After two openings it is not looked at again.
   */
  private async finishComing(): Promise<void> {
    const all = [...new Set(this.coming.flatMap(([ids]) => ids))].sort();
    await this.learn(await this.custodyOf(all));
    for (let i = 0; i < 2; i++) this.told.set(await this.log.noteKeys(all), false);
    this.coming = this.coming.flatMap(([ids, n]) => (n > 0 ? [] : [[ids, n + 1] as const]));
    this.noted.learned = true;
  }

  /** Takes in a write that says that keys are coming for these records, or that they came. */
  private expect(records: readonly string[]): void {
    const same = this.coming.findIndex(([ids]) => ids.join() === records.join());
    if (same < 0) this.coming.push([records, 0]);
    else this.coming.splice(same, 1);
    this.noted.learned = true;
  }

  /**
   * Destroys every key that the log says was redacted or has moved on. Opening, moving and pulling do
   * it already, each for what is new. This goes through everything again: call it after one of them threw, or
   * when `member` has learned who acts for whom.
   */
  settle(): Promise<void> {
    return this.inTurn(async () => {
      // Without a note, an opening after this was cut short does it again.
      await this.vault.setNote?.(STATE, new Uint8Array());
      this.noted = { state: null, at: Infinity, learned: false };
      await this.finish();
      this.noted = { state: null, at: 0, learned: false };
      await this.note(1);
      await this.upToNow();
    });
  }

  /**
   * Opens one tile that has no copy in `copies` yet, and says whether there may be more, so that the first read after the next
   * start waits for none of them. Call it in the background until it says no: after installing, restoring or
   * pulling, and whenever the app is idle. Saves and reads go between two calls. What it did is kept, so it may be stopped at
   * any time. Without `copies` there is nowhere to keep it, and it says no at once.
   */
  async warm(): Promise<boolean> {
    const { copies } = this;
    if (!copies) return false;
    await this.look();
    if (this.cold.length === 0) this.cold = await this.without(copies);
    const id = this.cold.pop();
    if (id === undefined) return false;
    this.tried.add(id);
    const [tile] = await this.log.tiles([id]);
    if (tile) {
      // One that was open before it could be copied is opened again, which makes the copy.
      this.opened.delete(id);
      await this.openTile(tile);
    }
    return true;
  }

  /** The tiles that are worth a copy, have none and were not tried since a record was closed or a key came. */
  private async without(copies: Copies): Promise<string[]> {
    const worth = (await this.log.found()).filter(
      ({ id, concept, rows, size }) =>
        !this.tried.has(id) &&
        !NOT_SEALED.has(concept) &&
        (rows.length >= WORTH_A_COPY || size >= WORTH_A_COPY_BYTES),
    );
    const out: string[] = [];
    for (const concept of new Set(worth.map((x) => x.concept))) {
      const ids = worth.filter((x) => x.concept === concept).map((x) => x.id);
      const have = await copies.keys(ids, this.shapeOf(concept));
      out.push(...ids.filter((id) => !have.has(id)));
    }
    return out;
  }

  /**
   * Checks every record held here once more: that its id is the hash of its content, and that its author signed
   * it. A record is checked when it comes in and a tile is checked against its name when it is read, so reading
   * does not do this. It finds what somebody changed in the store itself.
   */
  async verify(): Promise<Verified> {
    // Without the native check, so that this finds what that let through as well.
    const point = await this.log.point();
    const found = await (await this.log.asOf(point)).found();
    const refused: { id: string; why: string }[] = [];
    let records = 0;
    for (const { id } of found)
      for (const tile of await this.log.tiles([id])) {
        records += tile.count;
        for (const [at, record] of tile.ids.entries()) {
          const why = malformed(tile.record(at));
          if (why !== null) refused.push({ id: record, why });
        }
      }
    return { point, records, refused };
  }

  // Reading.

  /** Every tile in the ranges, but for those that a copy kept in `copies` says cannot match. */
  parts(concepts?: readonly string[], ranges?: Ranges, clues?: readonly Clue[]): Promise<Part[]> {
    return this.over(this.log).parts(concepts, ranges, clues);
  }

  /** The tiles that may hold these entities, by the copies kept. `null` without `copies`. */
  partsAbout(concept: string, entities: readonly string[]): Promise<Part[] | null> {
    return this.over(this.log).partsAbout(concept, entities);
  }

  /**
   * The tiles not yet `seen`, as they are stored: ids, concepts, authors, stamps and links can be read,
   * and the rest is closed. The log's own records of keys, signatures and commitments are left out.
   */
  async *unread(seen: ReadonlySet<string>, concepts?: readonly string[]): AsyncGenerator<Part> {
    await this.look();
    yield* asStored(this.log.unread(seen, concepts));
  }

  partsOf(ids: readonly string[]): Promise<Part[]> {
    return this.over(this.log).partsOf(ids);
  }

  /** The point this log has reached, as `Log.point` gives it. */
  point(): Promise<string | null> {
    return this.log.point();
  }

  /** Names the point this log has reached, as `Log.snapshot` does. */
  snapshot(name: string): Promise<string | null> {
    return this.log.snapshot(name);
  }

  snapshots(): Promise<Map<string, string | null>> {
    return this.log.snapshots();
  }

  /**
   * The records held here by a point, opened with the keys held now. So what was redacted or moved since
   * is closed in every snapshot too, and a key that came later opens what had already come.
   */
  asOf(point: string | null): Promise<Readable & Pick<Past, 'ids' | 'unread'>> {
    return this.pastOf(point, false);
  }

  private async pastOf(
    point: string | null,
    written: boolean,
  ): Promise<Readable & Pick<Past, 'ids' | 'unread'>> {
    const past = await this.log.asOf(point);
    return {
      ...this.over(past, written),
      ids: () => past.ids(),
      unread: (seen, concepts) => asStored(past.unread(seen, concepts)),
    };
  }

  /** @internal As `Log.numberAt`. */
  numberAt(point: string | null): Promise<number> {
    return this.log.numberAt(point);
  }

  /** @internal As `Log.cameAt`. */
  cameAt(ids: readonly string[]): Promise<Map<string, number>> {
    return this.log.cameAt(ids);
  }

  /**
   * The ids of the records that the writes after a number brought or say something of: a move and a signature stand for the
   * record they are about. With each comes what was made from it, which opens and closes as it does.
   * @internal
   */
  async touchedSince(n: number): Promise<string[]> {
    await this.look();
    const ids = await this.touchedAlone(n);
    return [...ids, ...(await this.leaning(this.log, ids))];
  }

  private async touchedAlone(n: number): Promise<string[]> {
    const own = (r: Rec) => r.concept === KEY_MOVE || r.concept === SIGNATURE;
    const about = (r: Rec) => (own(r) && r.refs[0]?.target) || r.id;
    const came = await this.log.touchedSince(n);
    // A report says something of the records it names, and of those whose keys they moved. What a version read as is about that version.
    const named = came.flatMap((r) =>
      r.concept === STOLEN_KEY || r.concept === WHOLE_VERSION ? r.refs.map((x) => x.target) : [],
    );
    const ids = [...came, ...(await this.log.scan({ ids: named }))].map(about);
    return [...new Set(ids)];
  }

  /**
   * The records that match, opened. One that cannot be opened has no entity to match, and stands with
   * an empty one and a body that says why: `{ '@sealed': true }`, or `{ '@moved': [...] }` or
   * `{ '@redacted': [...] }` with the moves that closed it, or `{ '@invalid': why }` when it opened and is not what its
   * concept holds.
   */
  scan(s: LogScan): Promise<Rec[]> {
    return this.over(this.log).scan(s);
  }

  /**
   * This log with each version as it was written, so that one which holds only what changed is shown as that.
   * @internal
   */
  get written(): Written {
    this.small ??= {
      ...this.over(this.log, true),
      asOf: (point) => this.pastOf(point, true),
      numberAt: (point) => this.numberAt(point),
      cameAt: (ids) => this.cameAt(ids),
      touchedSince: (n) => this.touchedAlone(n),
      point: () => this.point(),
      store: this.changesOf((s) => this.over(this.log, true).scan(s)),
      wholes: this.wholes,
    };
    return this.small;
  }

  /** Reads the sealed log, or its past, with what it holds opened. `written` leaves versions as they were written. */
  private over(
    log: Pick<Past, 'found' | 'partsOf' | 'scan'>,
    written = false,
  ): Required<Omit<Readable, 'notes'>> {
    const reader = {
      parts: async (
        concepts?: readonly string[],
        ranges: Ranges = {},
        clues: readonly Clue[] = [],
        entities?: readonly string[],
      ) => {
        await this.look();
        return this.openFound(
          await log.found(concepts, ranges),
          { clues, ...(entities && { entities }) },
          written,
        );
      },
      partsAbout: async (concept: string, entities: readonly string[]) => {
        await this.look();
        return this.copies
          ? this.openFound(await log.found([concept]), { entities }, written)
          : null;
      },
      partsOf: async (ids: readonly string[]) => {
        await this.look();
        return this.openAll(await log.partsOf(ids), written);
      },
      scan: (s: LogScan) => this.scanIn({ log, ...reader }, s),
      lostOf: async (concept: string) => {
        await this.look();
        return this.lostIn(log, concept, written);
      },
      onLost: (forget: () => void) => this.onLost(forget),
    };
    return reader;
  }

  private async scanIn(
    from: Pick<Past, 'partsOf'> & {
      log: Pick<Past, 'scan'>;
      parts: (
        concepts?: readonly string[],
        ranges?: Ranges,
        clues?: readonly Clue[],
        entities?: readonly string[],
      ) => Promise<Part[]>;
    },
    s: LogScan,
  ): Promise<Rec[]> {
    if ([s.ids, s.targets, s.entities, s.concepts].some((x) => x?.length === 0)) return [];
    const ids =
      s.ids ?? (s.targets && (await from.log.scan({ targets: s.targets })).map((r) => r.id));
    const parts = await (ids
      ? from.partsOf(ids)
      : from.parts(s.concepts, s.ranges, [], s.entities));
    const out: Rec[] = [];
    const may = mayScan(s);
    const about = !ids && s.entities ? new Set(s.entities) : null;
    for (const part of parts) {
      const { tile, closed } = part;
      for (const at of [...proposed(part, [], about), ...closedRows(closed)]) {
        if (!may(tile, at) || !inRanges(tile, at, s.ranges ?? {})) continue;
        const r = tile.record(at);
        if (inScan(s, r)) out.push(r);
      }
    }
    return out;
  }

  /**
   * The records of a concept that were redacted, and those whose key moved away from here. A version that holds only what
   * changed is among them when what it was made of is.
   */
  lostOf(concept: string): Promise<Lost> {
    return this.over(this.log).lostOf(concept);
  }

  private async lostIn(
    log: Pick<Past, 'scan' | 'partsOf'>,
    concept: string,
    written = false,
  ): Promise<Lost> {
    const { redacted, moved } = this;
    const idsOf = async (ids: Iterable<string>) =>
      (await log.scan({ ids: [...ids], concepts: [concept] })).map((r) => r.id).sort();
    const keys = await this.vault.get([...moved.values()].flat());
    const away = [...moved].filter(([, steps]) => !steps.some((s) => keys.has(s)));
    const lost = {
      redacted: await idsOf(redacted.keys()),
      moved: await idsOf(away.map(([id]) => id)),
    };
    if (written || !this.wholes.takes(concept)) return lost;
    const leaning = await this.leaning(log, [...lost.redacted, ...lost.moved]);
    const shut = (await this.openAll(await log.partsOf(leaning))).flatMap(({ tile, closed }) =>
      (['redacted', 'moved'] as const).flatMap((as) =>
        (closed?.[as] ?? []).map((at) => [as, tile.ids[at] as string] as const),
      ),
    );
    const also = (as: string) => shut.filter((x) => x[0] === as).map(([, id]) => id);
    return {
      redacted: [...new Set([...lost.redacted, ...also('redacted')])].sort(),
      moved: [...new Set([...lost.moved, ...also('moved')])].sort(),
    };
  }

  /** The versions that hold only what changed since one of these, or since another such version. None of `ids` is among them. */
  private async leaning(
    log: Pick<Past, 'scan' | 'partsOf'>,
    ids: readonly string[],
  ): Promise<string[]> {
    const out = new Set<string>();
    const concepts = this.wholes.concepts;
    const given = new Set(ids);
    for (let next = ids; concepts.length > 0 && next.length > 0;) {
      const wanted = new Set(next);
      const after = (await log.scan({ targets: next, concepts })).flatMap((r) =>
        wanted.has(baseOf(r) ?? '') && !given.has(r.id) && !out.has(r.id) ? [r.id] : [],
      );
      next = [...(await this.asWritten(after, log))].flatMap(([id, r]) =>
        'id' in r && isDiff(r.body) ? [id] : [],
      );
      for (const id of next) out.add(id);
    }
    return [...out];
  }

  /** These records as they were written, for those that are held. */
  private async asWritten(
    ids: readonly string[],
    log: Pick<Past, 'partsOf'> = this.log,
  ): Promise<Map<string, AsWritten>> {
    const out = new Map<string, AsWritten>();
    if (ids.length === 0) return out;
    // Listed first: one that comes while the log is read is then found here or by `catchUp`.
    const unknown = ids.filter((id) => !this.awaited.has(id));
    for (const id of unknown) this.awaited.add(id);
    for (const { tile, rows, closed } of await this.openAll(await log.partsOf(ids), true)) {
      for (const at of rows) out.set(tile.ids[at] as string, tile.record(at));
      for (const as of ['sealed', 'redacted', 'moved', 'invalid'] as const)
        for (const at of closed?.[as] ?? []) {
          const by = (tile.record(at).body as Obj)[as === 'redacted' ? REDACTED : MOVED];
          out.set(tile.ids[at] as string, { as, by: by ?? null });
        }
    }
    for (const id of out.keys()) this.awaited.delete(id);
    return out;
  }

  onLost(forget: () => void): void {
    this.listeners.push(forget);
  }

  /**
   * Calls `changed` after each save, pull, move or key that came through this log, and gives a function that stops it.
   * What another program writes to the same store is seen, and told, at the next of these or the next read.
   */
  onChange(changed: () => void): () => void {
    this.watchers.add(changed);
    return () => void this.watchers.delete(changed);
  }

  private tell(): void {
    for (const changed of this.watchers) changed();
  }

  /** @internal Counts the times that records held before could be read, or could not, otherwise than until then. */
  get era(): number {
    return this.epoch;
  }

  /** What became of a record, or why it cannot be read here. */
  async explain(id: string): Promise<Explained> {
    const [r] = await this.scan({ ids: [id] });
    if (!r) return { id, ...(await this.absent(id)) };
    const by = this.redacted.get(id);
    if (by) {
      const moves = await this.log.scan({ ids: by });
      return {
        id,
        state: 'redacted',
        by: moves.map(({ author, stamp }) => ({ author, stamp })),
        says: 'Its key was destroyed, so nobody can read it again.',
      };
    }
    const body = isObj(r.body) ? r.body : {};
    const shut = [SEALED, REDACTED, MOVED, INVALID].some((f) => Object.hasOwn(body, f));
    if (shut && typeof body[BASE] === 'string' && !Object.hasOwn(body, INVALID)) {
      const base = body[BASE];
      const { id: _, says, ...of } = await this.explain(base);
      const made = {
        id,
        base,
        says: `It holds only what changed since ${base}. Of that one: ${says}`,
      };
      return of.state === 'awaited' || of.state === 'sealed'
        ? { ...made, state: 'sealed', author: r.author }
        : { ...of, ...made };
    }
    if (Object.hasOwn(body, MOVED)) {
      const to = ((await this.custodyOf([id])).get(id)?.tips ?? []).map((t) => t.owner);
      return { id, state: 'moved', to, says: 'It belongs to someone else now.' };
    }
    if (Object.hasOwn(body, INVALID)) {
      const why = String(body[INVALID]);
      return { id, state: 'invalid', why, says: `It cannot be shown: ${why}.` };
    }
    if (Object.hasOwn(body, SEALED))
      return { id, state: 'sealed', author: r.author, says: 'It is waiting for its key.' };
    return { id, state: 'open', says: 'It can be read here.' };
  }

  private async absent(id: string) {
    const [held] = await this.log.scan({ ids: [id] });
    if (held) {
      const says = 'It is waiting for the signature of its author.';
      return { state: 'unsigned', author: held.author, says } as const;
    }
    const said = this.turned.get(id);
    if (typeof said === 'string')
      return { state: 'refused', why: said, says: `It was refused: ${said}.` } as const;
    if (said !== undefined)
      return { state: 'waiting', says: 'It came, and is waiting for permission.' } as const;
    const namedBy = (await this.log.scan({ targets: [id] })).map((r) => r.id).sort();
    return namedBy.length > 0
      ? ({ state: 'awaited', namedBy, says: 'It has not arrived yet.' } as const)
      : ({ state: 'unknown', says: 'Nothing here has heard of it.' } as const);
  }

  private async openAll(parts: readonly Part[], written = false): Promise<Part[]> {
    const out: Part[] = [];
    for (const { tile, rows } of parts)
      out.push(this.partOf(await this.openTile(tile, written), rows));
    return out;
  }

  private partOf(o: Opened, held: readonly number[]): Part {
    const { tile } = o;
    const rows = OPEN.has(tile.concept)
      ? held.filter((at) => this.signed.has(`${tile.authors[at]} ${tile.ids[at]}`))
      : held;
    if (o.sealed.size + o.redacted.size + o.moved.size + o.invalid.size === 0)
      return { tile, rows };
    const sealed = rows.filter((at) => o.sealed.has(at));
    const redacted = rows.filter((at) => o.redacted.has(at));
    const moved = rows.filter((at) => o.moved.has(at));
    const invalid = rows.filter((at) => o.invalid.has(at));
    const closed = new Set([...sealed, ...redacted, ...moved, ...invalid]);
    if (closed.size === 0) return { tile, rows };
    return {
      tile,
      rows: rows.filter((at) => !closed.has(at)),
      closed: { sealed, redacted, moved, invalid },
    };
  }

  /** Opens these tiles: from memory, or a copy, or the log. One that cannot hold what is sought may be left out. */
  private async openFound(
    found: readonly Named[],
    sought: Sought,
    written = false,
  ): Promise<Part[]> {
    const out = new Map<string, Opened | null>();
    for (const { id, concept } of found) {
      const hit = this.opened.get(written && this.wholes.takes(concept) ? `${id} written` : id);
      if (hit) out.set(id, hit);
    }
    const away = found.filter(({ id }) => !out.has(id));
    if (this.copies)
      for (const [id, o] of await this.fromCopies(this.copies, away, sought))
        // A copy holds whole versions. It can still say that a tile has nothing about an entity.
        if (!written || !o?.leans) out.set(id, o);
    const rest = away.flatMap(({ id }) => (out.has(id) ? [] : [id]));
    for (const tile of await this.log.tiles(rest))
      out.set(tile.id, await this.openTile(tile, written));
    return found.flatMap(({ id, rows }) => {
      const o = out.get(id);
      return o ? [this.partOf(o, rows)] : [];
    });
  }

  /** As a log's own, of what the tiles hold opened. Notes are kept with the copy of a tile, so without `copies` there are none. */
  async notes(concept: string, kind: NoteKind, ranges?: Ranges): Promise<Notes | null> {
    const { copies } = this;
    if (!copies || NOT_SEALED.has(concept)) return null;
    await this.look();
    for (;;) {
      const { epoch } = this;
      const found = await this.log.found([concept], ranges);
      if (this.doubt.size > 0 || found.reduce((n, x) => n + x.size, 0) <= this.memory) return null;
      const shape = this.shapeOf(concept);
      const locks = new Map<string, Lock>();
      const lock = async (ids: readonly string[]): Promise<void> => {
        for (const [id, key] of await copies.keys(ids, shape)) locks.set(id, lockOf(key));
      };
      await lock(found.map((x) => x.id));
      const having = found.filter((x) => locks.has(x.id)).map((x) => x.id);
      const firsts = await copies.notebook.first(
        having.map((id) => locks.get(id) as Lock),
        kind.name,
      );
      const kept = new Map(having.map((id, i) => [id, firsts[i]] as const));
      // Of tiles with a record whose key may still come there is no copy, so their notes are only held here.
      const loose = new Map<string, Loose>();
      const tiles: Noted[] = [];
      for (const named of found) {
        const { id, rows } = named;
        const first = kept.get(id);
        if (first) {
          const { redacted, note } = parted(first);
          const gone = rows.filter((at) => redacted.has(at));
          tiles.push({
            id,
            rows: gone.length === 0 ? rows : rows.filter((at) => !redacted.has(at)),
            ...(gone.length > 0 && {
              closed: { sealed: [], redacted: gone, moved: [], invalid: [] },
            }),
            first: note,
          });
          continue;
        }
        const had = this.loose.get(`${id} ${kind.name}`);
        if (had && had.asked.length === rows.length && had.asked.every((at, i) => at === rows[i])) {
          loose.set(id, had);
          tiles.push(had.noted);
          continue;
        }
        const [part] = await this.openFound([named], {});
        const { tile, closed, rows: open } = part as Part;
        const notes = kind.make(tile);
        const noted = {
          id,
          rows: open,
          ...(closed && { closed }),
          first: notes[0] as Uint8Array,
        };
        tiles.push(noted);
        if (!locks.has(id)) await lock([id]);
        const by = locks.get(id);
        const leaning = this.wholes.takes(concept);
        const every = tile.ids.flatMap((x, at) =>
          this.redacted.has(x) || (leaning && isShut(tile.record(at).body, REDACTED)) ? [at] : [],
        );
        if (by)
          await copies.notebook.write(by, kind.name, [
            joined([encoder.encode(JSON.stringify(every)), notes[0] as Uint8Array]),
            ...notes.slice(1),
          ]);
        else {
          const held = { asked: rows, noted, notes };
          loose.set(id, held);
          if (epoch === this.epoch)
            this.loose.set(
              `${id} ${kind.name}`,
              held,
              notes.reduce((n, x) => n + x.length, 0),
            );
        }
      }
      if (epoch !== this.epoch) continue;
      return {
        tiles,
        read: async (asked) => {
          const far = asked.filter(([id]) => !loose.has(id));
          const read = await copies.notebook.read(
            far.map(([id, at]) => [locks.get(id) as Lock, at]),
            kind.name,
          );
          if (epoch !== this.epoch) return null;
          if (read.some((x) => !x)) throw new PenError('a note is named and not held');
          let next = 0;
          return asked.map(([id, at]) => (loose.get(id)?.notes[at] ?? read[next++]) as Uint8Array);
        },
      };
    }
  }

  /** What the copies give of these tiles, with `null` for one that cannot hold what is sought. */
  private async fromCopies(
    copies: Copies,
    found: readonly Named[],
    sought: Sought,
  ): Promise<Map<string, Opened | null>> {
    const byConcept = new Map<string, string[]>();
    for (const { id, concept } of found) {
      const ids = byConcept.get(concept);
      if (ids) ids.push(id);
      else byConcept.set(concept, [id]);
    }
    for (;;) {
      const { epoch } = this;
      const out = new Map<string, Opened | null>();
      if (this.doubt.size > 0) return out;
      const read: [string, Opened, number][] = [];
      for (const [concept, all] of byConcept) {
        // A copy is taken once whoever keeps it has looked whether something was closed meanwhile. Until then it may
        // hold what was redacted since, and the epoch does not tell a reader that began after the redaction.
        const ids = all.filter((id) => !this.copying.has(id));
        const keys = await copies.keys(ids, this.shapeOf(concept));
        for (const id of await copies.without(keys, sought)) {
          out.set(id, null);
          keys.delete(id);
        }
        for (const [id, { bytes, redacted, leans }] of await copies.read(keys)) {
          const none = new Set<number>();
          const o: Opened = {
            tile: decodeTile(bytes),
            sealed: none,
            redacted: new Set(redacted),
            moved: none,
            invalid: none,
            bytes,
            from: leans ? new Set(leans.from) : NONE,
            ...(leans && { leans }),
          };
          // However it came to be there, a copy with the content of a redacted record is not read.
          if (o.tile.ids.some((r, at) => this.redacted.has(r) && !o.redacted.has(at))) continue;
          if (leans?.from.some((r) => this.redacted.has(r))) continue;
          read.push([id, o, bytes.length]);
          out.set(id, o);
        }
      }
      // Something was closed meanwhile, and a copy may have held it.
      if (epoch !== this.epoch) continue;
      for (const [id, o, size] of read) this.opened.set(id, o, size);
      return out;
    }
  }

  private shapeOf(concept: string): string {
    const shape = canonicalJson(this.shapes[concept] ?? {});
    const whole = this.wholes.takes(concept) ? ' whole' : '';
    return sha256Hex(encoder.encode(shape + whole)).slice(0, 32);
  }

  /** What is closed in a tile with these records, and in what it leans on. A copy made in one state is not read in another. */
  private stateOf(ids: readonly string[], leans?: Leans): string {
    const closed = [...ids, ...(leans?.from ?? [])].flatMap((id) => {
      const by = this.redacted.get(id);
      const steps = by ?? this.moved.get(id);
      if (!by && this.refused.has(id)) return [[id, INVALID]];
      return steps ? [[id, by ? REDACTED : MOVED, ...steps]] : [];
    });
    return sha256Hex(encoder.encode(JSON.stringify(closed))).slice(0, 32);
  }

  /** Keeps a copy of a tile that was opened whole, but for what is redacted. */
  private async keepCopy(copies: Copies, from: Tile, o: Opened): Promise<void> {
    const { bytes, leans } = o;
    if (NOT_SEALED.has(from.concept)) return;
    if (from.count < WORTH_A_COPY && bytes.length < WORTH_A_COPY_BYTES) return;
    // Nor one with a record that is not valid here: a later version of the app may know its concept.
    const closed = o.sealed.size + o.moved.size + o.invalid.size;
    if (closed + this.doubt.size > 0 || this.copying.has(from.id)) return;
    // Nor one with a version that is closed since its base was redacted: what it read as may still come.
    if ([...o.redacted].some((at) => !this.redacted.has(from.ids[at] as string))) return;
    const { epoch } = this;
    const name = `${this.shapeOf(from.concept)}/${this.stateOf(from.ids, leans)}`;
    this.copying.add(from.id);
    try {
      const { tile } = o;
      const open = tile.ids.flatMap((_, at) => (o.redacted.has(at) ? [] : [tile.record(at)]));
      const copy = { bytes, redacted: [...o.redacted], ...(leans && { leans }) };
      await copies.keep(from.id, name, from.ids, copy, open);
    } catch {
      // The log can still be read without it, only slower.
    }
    try {
      // Something was closed while it was being written, and was looked for among the copies before this one. Another program may
      // have closed it, and what it wrote is not taken in yet.
      if (epoch !== this.epoch || (await this.log.isBehind(this.at)))
        await copies.destroy(from.id, [name]);
    } catch (e) {
      this.doubt.add(from.ids[0] as string);
      throw e;
    } finally {
      this.copying.delete(from.id);
    }
  }

  /** The copies that hold something closed since they were made. */
  private async staleCopies(copies: Copies): Promise<Map<string, readonly string[]>> {
    const holding = await copies.holding(this.doubt);
    const out = new Map<string, readonly string[]>();
    for (const [id, names] of holding) {
      const [tile] = await this.log.tiles([id]);
      const { ids } = tile as Tile;
      const stale = [...names].flatMap(([name, leans]) =>
        name.endsWith(`/${this.stateOf(ids, leans)}`) ? [] : [name],
      );
      if (stale.length > 0) out.set(id, stale);
    }
    return out;
  }

  private async openTile(tile: Tile, written = false): Promise<Opened> {
    if (written || !this.wholes.takes(tile.concept)) return this.openWritten(tile);
    for (;;) {
      const hit = this.opened.get(tile.id);
      if (hit) return hit;
      const { epoch } = this;
      const found = await this.madeWhole(await this.openWritten(tile));
      // A key came or went meanwhile, or what one of them was made of did.
      if (epoch !== this.epoch) continue;
      this.opened.set(tile.id, found, found.bytes.length);
      if (this.copies) await this.keepCopy(this.copies, tile, found);
      return found;
    }
  }

  /** An opened tile with its versions whole. One that cannot be made whole is closed as what it was made of is. */
  private async madeWhole(o: Opened): Promise<Opened> {
    const records = o.tile.ids.map((_, at) => o.tile.record(at));
    const shut = { sealed: o.sealed, redacted: o.redacted, moved: o.moved, invalid: o.invalid };
    const open = records.filter((_, at) => !Object.values(shut).some((rows) => rows.has(at)));
    const small = open.filter((r) => isDiff(r.body));
    if (small.length === 0) return o;
    const wholes = await this.wholes.of(small);
    const now = { sealed: new Set<number>(), redacted: new Set<number>() };
    const out = { ...now, moved: new Set<number>(), invalid: new Set<number>() };
    for (const as of Object.keys(shut) as Shut[]) for (const at of shut[as]) out[as].add(at);
    const own = new Set(o.tile.ids);
    const from = new Set<string>();
    const taken = new Set<string>();
    const made = records.map((r, at): Rec => {
      const whole = wholes.get(r.id);
      if (!whole) return r;
      for (const id of whole.chain) from.add(id);
      if ('body' in whole) {
        for (const id of whole.chain) if (!own.has(id)) taken.add(id);
        return { ...r, body: whole.body };
      }
      out[whole.as].add(at);
      const said = {
        sealed: { [SEALED]: true },
        redacted: { [REDACTED]: whole.by },
        moved: { [MOVED]: whole.by },
        invalid: { [INVALID]: whole.why },
      }[whole.as];
      return { ...r, entity: '', body: { ...said, [BASE]: whole.base } as Rec['body'] };
    });
    const { bytes } = packTile(made, this.shapes[o.tile.concept] ?? {});
    const leans = { from: [...taken].sort() };
    return { tile: decodeTile(bytes), ...out, bytes, from, leans };
  }

  private async openWritten(tile: Tile): Promise<Opened> {
    const name = this.wholes.takes(tile.concept) ? `${tile.id} written` : tile.id;
    const hit = this.opened.get(name);
    if (hit) return hit;
    for (;;) {
      const { epoch } = this;
      const envelopes = tile.ids.map((_, at) => envelopeIn(tile, at));
      // The sealed bytes are read in the tile, so that no text is made of them.
      const stored = tile.ids.map((_, at) => tile.record(at, envelopes[at] !== null));
      const own = stored.map((r, at) => ({ ...r, key: envelopes[at]?.key ?? null }));
      const places = tile.ids.map((id, at) => (envelopes[at] ? this.placesOf(id) : []));
      const keys = await this.heldKeys(places.flat(), own);
      const sealed = new Set<number>();
      const redacted = new Set<number>();
      const moved = new Set<number>();
      const invalid = new Set<number>();
      const records = stored.map((r, at): Rec => {
        const envelope = envelopes[at];
        if (this.refused.has(r.id) && !this.redacted.has(r.id)) {
          invalid.add(at);
          return { ...r, entity: '', body: { [INVALID]: BY_A_THIEF } };
        }
        if (!envelope) {
          if (NOT_SEALED.has(r.concept) || !isWrittenOpen(r.body)) return r;
          const given = openBody(r.body);
          const read = given
            ? this.read(r.concept, { entity: r.entity, body: given.body })
            : { why: UNREADABLE };
          if (!('why' in read)) return { ...r, ...read };
          invalid.add(at);
          return { ...r, entity: '', body: { [INVALID]: read.why } };
        }
        const by = this.redacted.get(r.id);
        if (by) {
          redacted.add(at);
          return { ...r, body: { [REDACTED]: by } };
        }
        const place = places[at]?.find((step) => keys.has(step));
        const found = place === undefined ? null : unsealed(r, envelope, keys.get(place));
        const read = found && !('why' in found) ? this.read(r.concept, found) : found;
        if (read && 'why' in read) {
          invalid.add(at);
          return { ...r, body: { [INVALID]: read.why } };
        }
        if (read) return { ...r, ...read };
        const steps = this.moved.get(r.id);
        if (steps && place === undefined) {
          moved.add(at);
          return { ...r, body: { [MOVED]: steps } };
        }
        sealed.add(at);
        return { ...r, body: { [SEALED]: true } };
      });
      const { bytes } = packTile(records, this.shapes[tile.concept] ?? {});
      const closed = { sealed, redacted, moved, invalid };
      const found: Opened = { tile: decodeTile(bytes), ...closed, bytes, from: NONE };
      // A key came or went meanwhile, so this may be out of date already.
      if (epoch !== this.epoch) continue;
      this.opened.set(name, found, bytes.length);
      if (this.copies && name === tile.id) await this.keepCopy(this.copies, tile, found);
      return found;
    }
  }

  // Custody.

  /** The owners of these records' keys. */
  private async custodyOf(ids: readonly string[]): Promise<Map<string, Custody>> {
    const moves = await this.log.scan({ targets: ids, concepts: [KEY_MOVE] });
    return this.custody(
      moves.map((r) => moveOf(r) as Move),
      ids,
    );
  }

  /** The owners of the keys of the records named, by all the moves that name them. */
  private async custody(
    moves: readonly Move[],
    named: Iterable<string>,
  ): Promise<Map<string, Custody>> {
    const after = new Map<string, Move[]>();
    for (const move of moves) {
      const list = after.get(move.under);
      if (list) list.push(move);
      else after.set(move.under, [move]);
    }
    const out = new Map<string, Custody>();
    for (const r of await this.log.scan({ ids: [...named] })) {
      const key = keyIn(r.body);
      if (key === null) continue;
      const made = madeFor(r.author, key);
      const tips: Step[] = [];
      const redactions: string[] = [];
      let undecided = false;
      const steps: Step[] = [{ step: r.id, owner: r.author, by: r.author, under: null }];
      // A step is reached from the one it follows, so what counts only grows as moves arrive. Two
      // moves under one step are both followed, and one of them to nobody is enough.
      for (const at of steps) {
        const { step, owner } = at;
        const under = (after.get(step) ?? []).filter(
          (m) => m.record === r.id && !this.refused.has(m.id),
        );
        const next = under.filter((m) => this.member(m.author, owner));
        undecided ||= next.length < under.length;
        if (next.length === 0) tips.push(at);
        for (const m of next)
          if (m.to === null) redactions.push(m.id);
          else steps.push({ step: m.id, owner: m.to, by: m.author, under: step });
      }
      out.set(r.id, { made, steps, tips, redactions: redactions.sort(), undecided });
    }
    return out;
  }

  /** Works out who may read what from the whole log, and destroys the keys that nobody may use here any more. */
  private async finish(): Promise<void> {
    // Read first. What is written meanwhile is then looked at twice, and never missed.
    const { at } = await this.log.since(null);
    this.coming = [];
    const recent = await this.log.since(Math.max(0, at - MOST_SINCE_A_NOTE));
    for (const [, ids] of recent.keys) this.expect(ids);
    const signatures = await this.log.scan({ concepts: [SIGNATURE] });
    for (const r of signatures) this.signed.add(signedBy(r));
    const moves = (await this.log.scan({ concepts: [KEY_MOVE] })).map((r) => moveOf(r) as Move);
    for (const { record } of moves) this.named.add(record);
    await this.learn(await this.custody(moves, this.named));
    this.at = at;
    this.noted.learned = true;
  }

  /** Goes on from the last note, or does `finish` when there is none that fits this log. */
  private async goOn(): Promise<void> {
    const last = await this.lastNote();
    if (!last || (await this.log.since(null)).at - last.at > MOST_SINCE_A_NOTE) {
      await this.finish();
      return this.note(1);
    }
    const { state, at } = last;
    for (const x of state.signed) this.signed.add(x);
    for (const x of state.named) this.named.add(x);
    for (const x of state.undecided) this.undecided.add(x);
    for (const [id, by] of state.redacted) this.redacted.set(id, by);
    for (const [id, steps] of state.moved) this.moved.set(id, steps);
    for (const [id, n] of state.counted) this.count(id, n);
    this.coming = [...(state.coming ?? [])];
    this.at = at;
    this.noted = { state: state.point, at, learned: false };
    if (this.copies) {
      // The program may have ended while it made a copy of what was being closed.
      for (const id of [...this.redacted.keys(), ...this.moved.keys()]) this.doubt.add(id);
      await this.learn(new Map());
    }
    await this.catchUp();
    await this.note(NOTED_AT_OPENING);
  }

  /** The noted state, and the write up to which it holds. */
  private async lastNote(): Promise<{ readonly state: State; readonly at: number } | null> {
    const read = async <T>(name: string): Promise<T | null> => {
      const bytes = await this.vault.note?.(name);
      return bytes?.length ? (JSON.parse(decoder.decode(bytes)) as T) : null;
    };
    const state = await read<State>(STATE);
    if (state?.version !== 2) return null;
    const upTo = await read<readonly [string, string]>(UP_TO);
    // Another program on the same log may have noted a state since, which the other note is not about.
    for (const point of [upTo?.[0] === state.point ? upTo[1] : state.point, state.point]) {
      // A point that is not in this log's past is from another log, or from before this one was put back as it was.
      const at = await this.log.numberOf(point);
      if (at !== null) return { state, at };
    }
    return null;
  }

  /**
   * Notes the state in the vault once it is this many writes ahead of the last note. All keys that it closes are destroyed by
   * then. One that fails is made later: without it the next opening takes longer.
   */
  private async note(each: number): Promise<void> {
    const { at, noted } = this;
    if (!this.vault.setNote || at < noted.at + each) return;
    const text = (x: unknown): Uint8Array => encoder.encode(JSON.stringify(x));
    try {
      const point = (await this.log.pointAt(at)) as string;
      const same = noted.state !== null && !noted.learned;
      if (same) await this.vault.setNote(UP_TO, text([noted.state, point]));
      else {
        const state: State = {
          version: 2,
          point,
          signed: [...this.signed],
          redacted: [...this.redacted],
          moved: [...this.moved],
          counted: [...this.counted],
          named: [...this.named],
          undecided: [...this.undecided],
          coming: this.coming,
        };
        await this.vault.setNote(STATE, text(state));
      }
      this.noted = { state: same ? noted.state : point, at, learned: false };
    } catch {
      // The next one is as good.
    }
  }

  /**
   * Does for what was written since what `finish` does for everything, so that it costs as much as what is new.
   * When it throws, the next call does the same again. Both ways end alike, in any order and however it was split.
   */
  private async catchUp(): Promise<void> {
    const { at, tiles, keys } = await this.log.since(this.at);
    const touched = new Set(this.undecided);
    const came = new Set<string>();
    // What another program put in the vault opens here too, and what a version read as opens that version.
    for (const [n, ids] of keys) if (!this.told.has(n)) for (const id of ids) came.add(id);
    if (came.size > 0)
      for (const r of await this.log.scan({ ids: [...came], concepts: [WHOLE_VERSION] }))
        came.add(wholeOf(r));
    const reports: Rec[] = [];
    const named = new Set(this.stolen?.named());
    const late: Rec[] = [];
    for (let i = 0; i < tiles.length; i += READ_AT_ONCE)
      for (const tile of await this.log.tiles(tiles.slice(i, i + READ_AT_ONCE)))
        for (const [row, id] of tile.ids.entries()) {
          if (this.awaited.has(id)) came.add(id);
          // Its version may open by it.
          if (tile.concept === WHOLE_VERSION) came.add(id).add(wholeOf(tile.record(row)));
          if (this.stolen && tile.concept === STOLEN_KEY) reports.push(tile.record(row));
          else if (named.has(id)) late.push(tile.record(row));
          if (tile.concept === KEY_MOVE) {
            const { record } = moveOf(tile.record(row)) as Move;
            this.named.add(record);
            touched.add(record);
          } else if (tile.concept === SIGNATURE) {
            this.noted.learned = true;
            this.signed.add(signedBy(tile.record(row)));
          }
          // Its move came first.
          else if (this.named.has(id)) touched.add(id);
        }
    for (const id of await this.reports(reports)) touched.add(id);
    for (const id of this.judgeAgain(late)) touched.add(id);
    if (touched.size > 0) {
      this.noted.learned = true;
      await this.learn(await this.custodyOf([...touched]));
    }
    if (came.size > 0) {
      this.changed(came);
      for (const id of came) this.awaited.delete(id);
    }
    // Once all is done, since this is done again when it throws.
    for (const [n, ids] of keys) {
      if (this.told.get(n) ?? true) this.expect(ids);
      this.told.delete(n);
    }
    this.at = at;
    await this.note(NOTED_EACH);
  }

  /** Takes in reports of stolen keys, and gives the records whose keys may have another owner by them. */
  private async reports(reports: readonly Rec[]): Promise<Set<string>> {
    if (!this.stolen || reports.length === 0) return new Set();
    this.stolen.learn(reports);
    const ids = reports.flatMap((r) => r.refs.map((x) => x.target));
    return this.judgeAgain(await this.log.scan({ ids }));
  }

  /** Looks whether a report refuses these, and closes or opens them. Of a move it gives the record. */
  private judgeAgain(records: readonly Rec[]): Set<string> {
    const moved = new Set<string>();
    const fresh = new Set<string>();
    for (const r of records) {
      const now = this.stolen?.settled(r) === 'refused';
      if (now === this.refused.has(r.id)) continue;
      if (now) this.refused.add(r.id);
      else this.refused.delete(r.id);
      if (r.concept === KEY_MOVE) moved.add((moveOf(r) as Move).record);
      else fresh.add(r.id);
    }
    if (fresh.size > 0) {
      if (this.copies) for (const id of fresh) this.doubt.add(id);
      this.changed(fresh);
    }
    // `learn` goes through the copies for what is in doubt.
    return new Set([...moved, ...fresh]);
  }

  /** Takes in who owns these records' keys, and brings the vault and the copies to it. */
  private async learn(found: ReadonlyMap<string, Custody>): Promise<void> {
    const all = [...found];
    const fresh = new Set<string>();
    const take = ([id, c]: readonly [string, Custody]): void => {
      const gone = c.redactions.length > 0;
      // A move counted until a report refused it.
      if (!gone && this.redacted.delete(id)) fresh.add(id);
      if (!gone && c.steps.length === 1) {
        if (this.moved.delete(id)) fresh.add(id);
        if (this.counted.has(id)) this.count(id, 0);
        return;
      }
      this.count(id, c.steps.length - 1 + c.redactions.length);
      const [to, now] = gone ? [this.redacted, c.redactions] : [this.moved, stepsOf(c)];
      if (to.get(id)?.join() !== now.join()) fresh.add(id);
      to.set(id, now);
      if (gone) this.moved.delete(id);
    };
    const going = new Set(all.filter(([id, c]) => this.goes(id, c)));
    for (const x of all) if (!going.has(x)) take(x);
    if (going.size > 0 && this.wholes.concepts.length > 0) {
      // While they can still be read, and when the log is opened nothing says yet under which step. Cut short after this, the next
      // start finds it written.
      for (const [id, { steps }] of going)
        if (steps.length > 1)
          this.moved.set(
            id,
            steps.map((x) => x.step),
          );
      const whole = await this.wholeBefore(new Set([...going].map(([id]) => id)), true);
      if (whole.length > 0) await this.write(whole);
    }
    going.forEach(take);
    if (this.copies) for (const id of fresh) this.doubt.add(id);
    if (fresh.size > 0) this.changed(fresh);
    await this.carry(all.flatMap(([id, c]) => (this.moved.has(id) ? [c] : [])));
    const dead = all.flatMap(([id, c]) => {
      const live = new Set(this.placesOf(id));
      const past = c.steps.filter((x) => !live.has(x.step));
      return [
        ...past.flatMap(({ step }) => [step, waiting(step)]),
        ...(live.has(id) ? [] : [c.made]),
      ];
    });
    if (this.copies && this.doubt.size > 0) {
      for (const [tile, names] of await this.staleCopies(this.copies))
        await this.copies.destroy(tile, names);
    }
    if (dead.length > 0) await this.vault.destroy(dead);
    this.doubt.clear();
    // Last, so that one stays on the list until its keys are as they should be.
    for (const [id, c] of all)
      if (c.undecided) this.undecided.add(id);
      else this.undecided.delete(id);
  }

  private count(id: string, moves: number): void {
    this.moves += moves - (this.counted.get(id) ?? 0);
    this.counted.set(id, moves);
  }

  /**
   * Keeps what a move leaves here before the old name of the key is destroyed. An owner who held it
   * already goes on holding it, and whoever moved it away keeps it aside for the new owner.
   */
  private async carry(moved: readonly Custody[]): Promise<void> {
    const me = this.signer?.author;
    if (me === undefined) return;
    const wanted = moved.flatMap(({ made, steps, tips }) =>
      tips.flatMap((tip) => {
        const mine = this.member(me, tip.owner);
        if (!mine && tip.by !== me) return [];
        // An owner may have read it under any earlier step. For another owner only the last one counts.
        const from = mine
          ? steps.map((s) => s.step).filter((s) => s !== tip.step)
          : tip.under === null
            ? []
            : [tip.under];
        // The first step is the record, whose key may have its other name.
        const names = from.flatMap((s) => (s === steps[0]?.step ? [s, made] : [s]));
        return [{ from: names, to: mine ? tip.step : waiting(tip.step) }];
      }),
    );
    if (wanted.length === 0) return;
    const held = await this.vault.get([...new Set(wanted.flatMap((w) => w.from))]);
    const kept = new Map(
      wanted.flatMap(({ from, to }) => {
        const key = from.map((s) => held.get(s)).find((k) => k);
        return key ? [[to, key] as const] : [];
      }),
    );
    if (kept.size === 0) return;
    const names = moved.filter(({ tips }) =>
      tips.some(({ step }) => kept.has(step) || kept.has(waiting(step))),
    );
    await this.keepFor(
      names.flatMap((c) => c.steps[0]?.step ?? []),
      kept,
    );
  }

  /** What was opened under the old state is dropped here and by whoever keeps answers made of it. */
  private changed(ids: ReadonlySet<string>): void {
    this.epoch++;
    this.copies?.forget();
    this.cold = [];
    this.tried.clear();
    this.loose.drop(() => true);
    this.wholes.forget();
    this.opened.drop(
      ({ tile, from }) => tile.ids.some((id) => ids.has(id)) || [...from].some((id) => ids.has(id)),
    );
    for (const forget of this.listeners) forget();
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.last.then(work);
    this.last = mine.catch(() => undefined);
    return mine;
  }
}

const isShut = (body: unknown, as: string): boolean => isObj(body) && Object.hasOwn(body, as);

/** The steps that its key is held under now. */
const stepsOf = (c: Custody): string[] => c.tips.map((t) => t.step).sort();

/** The version that a record of `WHOLE_VERSION` is about. */
const wholeOf = (r: Rec): string => r.refs.find((x) => x.role === WHOLE_OF)?.target ?? '';

const moved = (id: string, under: string, author: string, stamp: number, to: string | null) => ({
  ...{ concept: KEY_MOVE, author, stamp, entity: '', body: { to } },
  refs: [
    { role: 'moves', target: id },
    { role: 'under', target: under },
  ],
});

/** The author and the commitment that a signature is for, as `signed` holds them. */
const signedBy = (r: Rec): string => `${r.author} ${r.refs[0]?.target}`;

/** Content as a tile holds it, or a throw when it holds what JSON or Rust cannot. */
function plainOf(c: Content): Content {
  const copy = plainCopy(c.body);
  const plain =
    copy !== undefined && typeof c.entity === 'string' && hasWholeText(c.entity)
      ? { entity: c.entity, body: copy }
      : normal({ id: '', concept: '', author: '', stamp: 0, refs: [], ...c });
  if (!hasWholeText(plain.body)) throw new PenError(HALVED);
  const { entity, body } = plain;
  // A sent record could otherwise pass for one that is closed.
  const taken = RESERVED.find((f) => isObj(body) && Object.hasOwn(body, f));
  if (taken) throw new PenError(`${taken} is not a name for a field`);
  return { entity, body };
}

/** What was sealed, or why it is no content at all, or `null` when the key is missing or another record's. */
function unsealed(
  r: Rec,
  envelope: Envelope,
  key: Uint8Array | undefined,
): Content | { readonly why: string } | null {
  if (!key || sha256Hex(key) !== envelope.key) return null;
  try {
    return plainOf(readContent(unseal(key, NONCE, envelope.content, about(r))));
  } catch (e) {
    // Whoever sealed it sealed something else than a record.
    if (
      e instanceof DecryptionError ||
      e instanceof SyntaxError ||
      e instanceof TypeError ||
      e instanceof TileError ||
      e instanceof PenError
    )
      return { why: UNREADABLE };
    throw e;
  }
}
