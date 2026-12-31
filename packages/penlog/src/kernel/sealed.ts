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
import { Copies, joined, lockOf, split, type Sought } from './copies.ts';
import type { Lock, Noted, NoteKind, Notes } from './notes.ts';
import type { Engine } from './engine.ts';
import type { Clue } from './filter.ts';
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
import { Together } from './together.ts';
import type { Vault } from './vault.ts';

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
const RESERVED = [SEALED, REDACTED, MOVED, INVALID];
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
  concepts: [...(x.concepts ?? []), ...NOT_SEALED],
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
}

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
export type Explained = { readonly id: string; readonly says: string } & (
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
  /** Every record that a held move names, itself held or not. Only these can have another owner than their author. */
  private readonly named = new Set<string>();
  /** Those with a move that `member` may still come to count, which are looked at each time. */
  private readonly undecided = new Set<string>();
  /** The number of the last write that all of this was worked out from. */
  private at = 0;
  private readonly opened: Cache<Opened>;
  /** Notes of tiles that have no copy, as they are until something is closed or a key comes. */
  private readonly loose: Cache<Loose>;
  private readonly memory: number;
  private readonly copies: Copies | undefined;
  /** Records closed since the copies were last gone through. While there are any, no copy is read. */
  private readonly doubt = new Set<string>();
  private readonly copying = new Set<string>();
  /** Counts the times that what can be read has changed. */
  private epoch = 0;
  private readonly listeners: (() => void)[] = [];
  private readonly watchers = new Set<() => void>();
  /** Records that the door did not take, and why. */
  private readonly turned = new Map<string, DoorAnswer>();
  private last: Promise<unknown> = Promise.resolve();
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
    this.log = new Log({
      engine: o.engine,
      // Its bodies are sealed, so nobody could search by them.
      filters: false,
      door: (r) => {
        const wrong = this.mine.has(r.id) ? null : malformed(r, o.nativeCheck);
        const said = wrong ?? o.door(r);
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
    const own = [...this.plain].find((concept) => NOT_SEALED.has(concept));
    if (own) throw new PenError(`${own} is the log's own, and is stored in one way`);
    this.vault = o.vault;
    this.shapes = o.shapes ?? {};
    this.member = o.member ?? ((who, owner) => who === owner);
  }

  /** Opens the log, and finishes any redaction that was cut short. */
  static async open(options: SealedLogOptions): Promise<SealedLog> {
    const log = new SealedLog(options);
    await log.settle();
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
    const records = await this.sign(stored);
    // One that is written open twice, word for word, is one record.
    await this.write([...new Map(records.map((r) => [r.id, r])).values()]);
    return records.map((r) => r.id);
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
      mark: async () => `${await this.log.mark()}.${this.epoch}`,
      addedSince: async (mark) => {
        const [number = '', epoch] = mark.split('.');
        // What was opened before may be closed now, or the other way round.
        if (Number(epoch) !== this.epoch) return null;
        const ids = await this.log.idsSince(number);
        const came = ids && (await this.scan({ ids }));
        if (!came) return null;
        // A commitment is shown from its signature on, which may come in a later write than it did.
        const had = new Set(ids);
        const signed = came.flatMap((r) => {
          const target = r.concept === SIGNATURE ? r.refs[0]?.target : undefined;
          return target !== undefined && !had.has(target) ? [target] : [];
        });
        const added =
          signed.length > 0 ? [...came, ...(await this.scan({ ids: [...new Set(signed)] }))] : came;
        return Number(epoch) === this.epoch ? added : null;
      },
      onLost: (forget) => this.onLost(forget),
      onChange: (changed) => this.onChange(changed),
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
        moves.push({
          concept: KEY_MOVE,
          author,
          stamp: by.stamp,
          entity: '',
          refs: [
            { role: 'moves', target: id },
            { role: 'under', target: tip.step },
          ],
          body: { to: by.to },
        });
      }
      // The fact is written before the key goes, so a power cut between the two leaves work to
      // finish and never a record that cannot be read for no stated reason.
      if (moves.length > 0) {
        await this.write(await this.sign(moves));
        await this.catchUp();
        this.tell();
      }
      return { moved: moves.map((m) => m.refs[0]?.target as string), left: left.sort() };
    });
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
  served(): Required<TileSource> {
    return this.log.served();
  }

  /**
   * Takes the tiles not seen before, the newest first, and destroys the key of every record they redact. What has come can
   * be read while the rest is on its way, and nothing waits for the source but this.
   */
  async pull(remote: TileSource, place?: Place, options: PullOptions = {}): Promise<Pulled> {
    const share = (take: () => Promise<void>): Promise<void> =>
      this.inTurn(async () => {
        try {
          await take();
        } finally {
          await this.catchUp();
          this.tell();
        }
      });
    try {
      return await this.log.pullInShares(remote, place, options, share);
    } finally {
      // Also when nothing came: another program may have written a redaction to the same store.
      await share(async () => undefined);
    }
  }

  /**
   * The keys held of these records, to hand to a reader over a channel that keeps them secret. Each is
   * named by the step it is held under: the record's id, or that of the move that gave it.
   */
  async keys(ids: readonly string[]): Promise<Map<string, Uint8Array>> {
    const steps = ids.flatMap((id) => this.placesOf(id));
    return this.heldKeys(steps, await this.keysOf(ids));
  }

  /**
   * The keys of these records that were moved here to another owner and wait to be sent to them. They
   * no longer open anything in this log.
   */
  async handover(ids: readonly string[]): Promise<Map<string, Uint8Array>> {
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
  handed(ids: readonly string[]): Promise<void> {
    return this.inTurn(() =>
      this.vault.destroy(ids.flatMap((id) => this.placesOf(id)).map(waiting)),
    );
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
      const recordOf = new Map(
        (await this.log.scan({ ids: [...keys.keys()] })).map((r) => [
          r.id,
          r.concept === KEY_MOVE ? (moveOf(r) as Move).record : r.id,
        ]),
      );
      const held = new Map(
        (await this.keysOf([...new Set(recordOf.values())])).map((r) => [r.id, r.key]),
      );
      const good = new Map(
        [...keys].filter(([step, key]) => {
          const id = recordOf.get(step);
          return (
            id !== undefined && this.placesOf(id).includes(step) && held.get(id) === sha256Hex(key)
          );
        }),
      );
      if (good.size > 0) {
        // Noted first. Cut short here, whoever follows the log looks once more at what is still closed.
        const named = new Set([...good.keys()].map((step) => recordOf.get(step) as string));
        await this.log.noteKeys([...named].sort());
      }
      await this.vault.put(good);
      if (good.size > 0)
        this.changed(new Set([...good.keys()].map((step) => recordOf.get(step) as string)));
      if (good.size > 0) this.tell();
      return { taken: good.size, refused: [...keys.keys()].filter((step) => !good.has(step)) };
    });
  }

  /**
   * Destroys every key that the log says was redacted or has moved on. Opening, moving and pulling do
   * it already, each for what is new. This goes through everything again: call it after one of them threw, or
   * when `member` has learned who acts for whom.
   */
  settle(): Promise<void> {
    return this.inTurn(() => this.finish());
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
  unread(seen: ReadonlySet<string>, concepts?: readonly string[]): AsyncGenerator<Part> {
    return asStored(this.log.unread(seen, concepts));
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
  async asOf(point: string | null): Promise<Readable & Pick<Past, 'ids' | 'unread'>> {
    const past = await this.log.asOf(point);
    return {
      ...this.over(past),
      ids: () => past.ids(),
      unread: (seen, concepts) => asStored(past.unread(seen, concepts)),
    };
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

  /** Reads the sealed log, or its past, with what it holds opened. */
  private over(log: Pick<Past, 'found' | 'partsOf' | 'scan'>): Required<Omit<Readable, 'notes'>> {
    const reader = {
      parts: async (
        concepts?: readonly string[],
        ranges: Ranges = {},
        clues: readonly Clue[] = [],
        entities?: readonly string[],
      ) =>
        this.openFound(await log.found(concepts, ranges), { clues, ...(entities && { entities }) }),
      partsAbout: async (concept: string, entities: readonly string[]) =>
        this.copies ? this.openFound(await log.found([concept]), { entities }) : null,
      partsOf: async (ids: readonly string[]) => this.openAll(await log.partsOf(ids)),
      scan: (s: LogScan) => this.scanIn({ log, ...reader }, s),
      lostOf: (concept: string) => this.lostIn(log, concept),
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
    for (const { tile, rows, closed } of parts)
      for (const at of [...rows, ...closedRows(closed)]) {
        if (!may(tile, at) || !inRanges(tile, at, s.ranges ?? {})) continue;
        const r = tile.record(at);
        if (inScan(s, r)) out.push(r);
      }
    return out;
  }

  /** The records of a concept that were redacted, and those whose key moved away from here. */
  lostOf(concept: string): Promise<Lost> {
    return this.lostIn(this.log, concept);
  }

  private async lostIn(log: Pick<Past, 'scan'>, concept: string): Promise<Lost> {
    const { redacted, moved } = this;
    const idsOf = async (ids: Iterable<string>) =>
      (await log.scan({ ids: [...ids], concepts: [concept] })).map((r) => r.id).sort();
    const keys = await this.vault.get([...moved.values()].flat());
    const away = [...moved].filter(([, steps]) => !steps.some((s) => keys.has(s)));
    return {
      redacted: await idsOf(redacted.keys()),
      moved: await idsOf(away.map(([id]) => id)),
    };
  }

  onLost(forget: () => void): void {
    this.listeners.push(forget);
  }

  /**
   * Calls `changed` after each save, pull, move or key that came through this log, and gives a function that stops it.
   * What another program writes to the same store is seen at the next of these.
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

  private async openAll(parts: readonly Part[]): Promise<Part[]> {
    const out: Part[] = [];
    for (const { tile, rows } of parts) out.push(this.partOf(await this.openTile(tile), rows));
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
  private async openFound(found: readonly Named[], sought: Sought): Promise<Part[]> {
    const out = new Map<string, Opened | null>();
    for (const { id } of found) {
      const hit = this.opened.get(id);
      if (hit) out.set(id, hit);
    }
    const away = found.filter(({ id }) => !out.has(id));
    if (this.copies)
      for (const [id, o] of await this.fromCopies(this.copies, away, sought)) out.set(id, o);
    const rest = away.flatMap(({ id }) => (out.has(id) ? [] : [id]));
    for (const tile of await this.log.tiles(rest)) out.set(tile.id, await this.openTile(tile));
    return found.flatMap(({ id, rows }) => {
      const o = out.get(id);
      return o ? [this.partOf(o, rows)] : [];
    });
  }

  /** As a log's own, of what the tiles hold opened. Notes are kept with the copy of a tile, so without `copies` there are none. */
  async notes(concept: string, kind: NoteKind, ranges?: Ranges): Promise<Notes | null> {
    const { copies } = this;
    if (!copies || NOT_SEALED.has(concept)) return null;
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
        const every = tile.ids.flatMap((x, at) => (this.redacted.has(x) ? [at] : []));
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
        for (const [id, { bytes, redacted }] of await copies.read(keys)) {
          const none = new Set<number>();
          const o = {
            tile: decodeTile(bytes),
            sealed: none,
            redacted: new Set(redacted),
            moved: none,
            invalid: none,
          };
          // However it came to be there, a copy with the content of a redacted record is not read.
          if (o.tile.ids.some((r, at) => this.redacted.has(r) && !o.redacted.has(at))) continue;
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
    return sha256Hex(encoder.encode(canonicalJson(this.shapes[concept] ?? {}))).slice(0, 32);
  }

  /** What is closed in a tile with these records. A copy made in one state is not read in another. */
  private stateOf(ids: readonly string[]): string {
    const closed = ids.flatMap((id) => {
      const by = this.redacted.get(id);
      const steps = by ?? this.moved.get(id);
      return steps ? [[id, by ? REDACTED : MOVED, ...steps]] : [];
    });
    return sha256Hex(encoder.encode(JSON.stringify(closed))).slice(0, 32);
  }

  /** Keeps a copy of a tile that was opened whole, but for what is redacted. */
  private async keepCopy(copies: Copies, from: Tile, o: Opened, bytes: Uint8Array): Promise<void> {
    if (NOT_SEALED.has(from.concept)) return;
    if (from.count < WORTH_A_COPY && bytes.length < WORTH_A_COPY_BYTES) return;
    // Nor one with a record that is not valid here: a later version of the app may know its concept.
    const closed = o.sealed.size + o.moved.size + o.invalid.size;
    if (closed + this.doubt.size > 0 || this.copying.has(from.id)) return;
    const { epoch } = this;
    const name = `${this.shapeOf(from.concept)}/${this.stateOf(from.ids)}`;
    this.copying.add(from.id);
    try {
      const { tile } = o;
      const open = tile.ids.flatMap((_, at) => (o.redacted.has(at) ? [] : [tile.record(at)]));
      await copies.keep(from.id, name, from.ids, { bytes, redacted: [...o.redacted] }, open);
    } catch {
      // The log can still be read without it, only slower.
    }
    try {
      // Something was closed while it was being written, and was looked for among the copies before this one.
      if (epoch !== this.epoch) await copies.destroy(from.id, [name]);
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
      const state = this.stateOf((tile as Tile).ids);
      const stale = names.filter((n) => !n.endsWith(`/${state}`));
      if (stale.length > 0) out.set(id, stale);
    }
    return out;
  }

  private async openTile(tile: Tile): Promise<Opened> {
    const hit = this.opened.get(tile.id);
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
      const found = { tile: decodeTile(bytes), sealed, redacted, moved, invalid };
      // A key came or went meanwhile, so this may be out of date already.
      if (epoch !== this.epoch) continue;
      this.opened.set(tile.id, found, bytes.length);
      if (this.copies) await this.keepCopy(this.copies, tile, found, bytes);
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
        const under = (after.get(step) ?? []).filter((m) => m.record === r.id);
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
    const signatures = await this.log.scan({ concepts: [SIGNATURE] });
    for (const r of signatures) this.signed.add(signedBy(r));
    const moves = (await this.log.scan({ concepts: [KEY_MOVE] })).map((r) => moveOf(r) as Move);
    for (const { record } of moves) this.named.add(record);
    await this.learn(await this.custody(moves, this.named));
    this.at = at;
  }

  /**
   * Does for what was written since what `finish` does for everything, so that it costs as much as what is new.
   * When it throws, the next call does the same again. Both ways end alike, in any order and however it was split.
   */
  private async catchUp(): Promise<void> {
    const { at, tiles } = await this.log.since(this.at);
    const touched = new Set(this.undecided);
    for (let i = 0; i < tiles.length; i += READ_AT_ONCE)
      for (const tile of await this.log.tiles(tiles.slice(i, i + READ_AT_ONCE)))
        for (const [row, id] of tile.ids.entries()) {
          if (tile.concept === KEY_MOVE) {
            const { record } = moveOf(tile.record(row)) as Move;
            this.named.add(record);
            touched.add(record);
          } else if (tile.concept === SIGNATURE) this.signed.add(signedBy(tile.record(row)));
          // Its move came first.
          else if (this.named.has(id)) touched.add(id);
        }
    if (touched.size > 0) await this.learn(await this.custodyOf([...touched]));
    this.at = at;
  }

  /** Takes in who owns these records' keys, and brings the vault and the copies to it. */
  private async learn(found: ReadonlyMap<string, Custody>): Promise<void> {
    const all = [...found];
    const fresh = new Set<string>();
    for (const [id, c] of all) {
      const gone = c.redactions.length > 0;
      if (!gone && c.steps.length === 1) continue;
      const [to, now] = gone
        ? [this.redacted, c.redactions]
        : [this.moved, c.tips.map((t) => t.step).sort()];
      if (to.get(id)?.join() !== now.join()) fresh.add(id);
      to.set(id, now);
      if (gone) this.moved.delete(id);
    }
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
    if (kept.size > 0) await this.vault.put(kept);
  }

  /** What was opened under the old state is dropped here and by whoever keeps answers made of it. */
  private changed(ids: ReadonlySet<string>): void {
    this.epoch++;
    this.copies?.forget();
    this.loose.drop(() => true);
    this.opened.drop(({ tile }) => tile.ids.some((id) => ids.has(id)));
    for (const forget of this.listeners) forget();
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.last.then(work);
    this.last = mine.catch(() => undefined);
    return mine;
  }
}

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
