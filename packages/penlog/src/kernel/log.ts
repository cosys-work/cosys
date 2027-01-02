/**
 * The log: MACER records in, MACER records out, kept as tiles. It is a `Store` in PrismQL's sense, so
 * PrismQL runs over it unchanged.
 *
 * Every write adds entries and none changes one:
 *
 * | key | holds |
 * | --- | --- |
 * | `t/<tile>` | a tile's bytes |
 * | `f/<tile>` | which values its records may hold (`filter.ts`) |
 * | `b/<piece>` | a piece of a file, encrypted (`files.ts`) |
 * | `w/<tile>/<kind>/<n>` | what a reader noted of a tile (`notes.ts`). It can be made again, and is not copied to another store |
 * | `x/<tile>` | that the tile was taken, so it is not fetched again |
 * | `h/<sheet>` | which keys are on a sheet in a mailbox: the first 8 bytes of each step (`mailbox.ts`) |
 * | `m/<concept>/<tile>` | what this device worked out about a tile: counts, zones, repeats |
 * | `v/<concept>/<tile>` | that larger tiles now hold this tile's records |
 * | `r/<record>` | where a record is |
 * | `n/<number>` | what one write brought: tiles, or keys for records. Numbers have no gaps |
 * | `s/<name>` | the point in the log that a snapshot names |
 * | `e/<entity>/<concept>/<record>`, `l/<target>/<role>/<record>` | the records of an entity, unless it is empty, and those that point at a target |
 *
 * `r/<record>` is written with the record, so a record has one home, whichever program wrote it first.
 *
 * @module
 */

import { bytesToHex, randomKey } from '@cosys/crypto';
import { GRANT, PenError, type Rec } from '@cosys/meta';
import { ATTEST, canonicalJson, COMMITMENT, inScan, type Scan, type Store } from '@cosys/prismql';

import { Cache } from './cache.ts';
import type { Engine, Entry } from './engine.ts';
import { filterOf, mayMatch, type Clue } from './filter.ts';
import {
  covers as coversAll,
  interestOf,
  lackOf,
  markOf,
  wantedBy,
  type Interest,
  type Lack,
  type Takes,
} from './interest.ts';
import { Notebook, plainLock, type Lock, type Noted, type NoteKind, type Notes } from './notes.ts';
import type { Remote, TileSource, Tail } from './remote.ts';
import type { Content } from './sealed.ts';
import { Together } from './together.ts';
import {
  decodeTile,
  packTile,
  sizeIn,
  textOf,
  TileError,
  unfit,
  type EncodedTile,
  type Shapes,
  type Tile,
} from './tile.ts';

/** PrismQL's own records, which every log keeps open. A sealed one reads them once their author's signature is held too. */
export const OPEN: ReadonlySet<string> = new Set([COMMITMENT, ATTEST]);

/** Lowest and highest value allowed, either of them open. */
export type Range = readonly [low: number | null, high: number | null];

/** Ranges by path. A record without a number at the path is outside every range of it. */
export type Ranges = Readonly<Record<string, Range>>;

/**
 * What a scan of a log asks for: PrismQL's conditions, and ranges that numbers in the record have to lie in.
 */
export interface LogScan extends Scan {
  readonly ranges?: Ranges;
}

/** Said by a door of a record that what is held now does not allow, such as before its grant has come. */
export const NOT_YET: unique symbol = Symbol('not yet');

/** What a door says of a record: `null` lets it in, a text says why it never may, and `NOT_YET` has it wait. */
export type DoorAnswer = string | null | typeof NOT_YET;

/** A door said `NOT_YET`. The same record may be let in later. */
export class NotYetError extends PenError {}

/**
 * A record ends one other, and answers a request for it, which is a record too, as `deletionRequest` of `@cosys/prismql` is.
 * Its refs say so, and they are never sealed, so any log can tell. To withdraw a grant is not to delete.
 */
function unasked(r: Rec): PenError | null {
  const count = (role: string): number => r.refs.filter((x) => x.role === role).length;
  if (r.concept === GRANT || count('retracts') === 0) return null;
  if (count('retracts') === 1 && count('answers') === 1) return null;
  return new PenError(
    `${r.id} is refused: it has to end one record and name one request that it answers`,
  );
}

function turnedAway(id: string, said: DoorAnswer): PenError | null {
  if (said === null) return null;
  return said === NOT_YET
    ? new NotYetError(`${id} is not allowed yet`)
    : new PenError(`${id} is refused at the door: ${said}`);
}

/** What a `Log` is opened with. Only `engine` and `door` are required. */
export interface LogOptions {
  readonly engine: Engine;
  /**
   * Judges every record before it is written, whether it was appended here or pulled from a remote.
   * Every device has to answer alike on the same records, or they come to hold different logs.
   */
  readonly door: (r: Rec) => DoorAnswer;
  /**
   * Reads what a record of this concept holds, as a sealed log's does (`kindsOf`), after the door has let its author in. A
   * record is kept as it was given, since its id was made of that, so one that is read as something else is refused: a
   * default that was filled in, say. Give `append` what the kind reads. A concept it does not know waits, and a later
   * version that knows it takes it at the next pull. Without this, records hold what they are given.
   */
  readonly content?: (concept: string, content: Content) => Content | null;
  /**
   * What to take from others, everything when absent. A tile comes whole, with whatever else is in it, and
   * what is appended here is kept either way. It may be widened when the log is next opened, and the next
   * pull then lists each source whole once.
   */
  readonly interest?: Interest;
  /** Which fields of a concept's body get a packed column in the tiles this device writes. */
  readonly shapes?: Shapes;
  /**
   * How many bytes of tiles to keep in memory, 64 MB when absent. A search is slow when it does not fit
   * all that it looks through: 100,000 vectors of 128 numbers take about 60 MB, and their records more.
   */
  readonly memory?: number;
  /** Whether to keep beside each tile which values it may hold, for searches by value. Yes when absent. */
  readonly filters?: boolean;
}

/**
 * The role of a ref to the record that this one was made from: an embedding, a transcript, a small
 * picture. It says something of the other's content, so a redaction or a move of that one reaches it.
 */
export const MADE_FROM = 'made-from';
/** The role of a ref to a record that this one takes the place of. */
export const SUPERSEDES = 'supersedes';

/** Records are looked up one by one when they are fewer than one in this many. */
const FEW = 20;

const bodiesOf = (tile: Tile): unknown[] =>
  Array.from({ length: tile.count }, (_, at) => tile.body(at));

/** How many sizes of tile have their list of rows kept. */
const SIZES = 64;
const everyRows = new Map<number, readonly number[]>();
/** The places of all the records of a tile with so many. Tiles of one size share the list, since each read asks for it. */
function everyRow(count: number): readonly number[] {
  let rows = everyRows.get(count);
  if (!rows) {
    if (everyRows.size === SIZES) everyRows.clear();
    everyRows.set(count, (rows = Object.freeze(Array.from({ length: count }, (_, at) => at))));
  }
  return rows;
}

/** The places of a tile's records that no other tile gave before it. */
function rowsBut({ count, repeats }: Pick<Meta, 'count' | 'repeats'>): readonly number[] {
  const rows = everyRow(count);
  if (repeats.length === 0) return rows;
  const not = new Set(repeats);
  return rows.filter((at) => !not.has(at));
}

/** A tile a reader should read, and the rows to read in it: those that no other tile gives. */
export interface Part {
  readonly tile: Tile;
  readonly rows: readonly number[];
  /**
   * Rows whose record exists and whose body cannot be read: no key has come yet, the record was
   * redacted, or its key moved to someone else. They are kept out of `rows`, so a reader of content never takes one for an empty body.
   */
  readonly closed?: Closed;
}
/** The rows of a tile whose content cannot be read, by the reason why. */
export interface Closed {
  readonly sealed: readonly number[];
  readonly redacted: readonly number[];
  readonly moved: readonly number[];
  /** Opened, and not what a record of its concept holds. */
  readonly invalid: readonly number[];
}
/** All the closed rows of a part, whatever the reason. None when nothing in it is closed. */
export const closedRows = (closed: Closed | undefined): number[] =>
  closed ? [...closed.sealed, ...closed.redacted, ...closed.moved, ...closed.invalid] : [];

/** The records an answer went without because their content was taken away, by id. */
export interface Lost {
  /** Redacted: nobody can read them again. Only grows. */
  readonly redacted: readonly string[];
  /** Their key moved to another owner, and has not been handed to this device since. */
  readonly moved: readonly string[];
}

/** What the readers of user space need: a `Log`, or a `SealedLog` opened with the keys held here. */
export interface Readable {
  /**
   * The tiles of these concepts, all of them when absent. One that cannot hold a record inside the
   * ranges and with the clues may be left out, so the caller still tests each record.
   */
  parts(concepts?: readonly string[], ranges?: Ranges, clues?: readonly Clue[]): Promise<Part[]>;
  /**
   * The records of these entities, by an index. `null` when they are so many that reading every tile is
   * quicker. A log that cannot tell whose a record is has no such index.
   */
  partsAbout?(concept: string, entities: readonly string[]): Promise<Part[] | null>;
  partsOf(ids: readonly string[]): Promise<Part[]>;
  scan(s: LogScan): Promise<Rec[]>;
  /** The records of a concept that were redacted or moved away. A log that seals nothing has none. */
  lostOf?(concept: string): Promise<Lost>;
  /** Calls back when content that was readable is no longer, so that no copy of it is kept. */
  onLost?(forget: () => void): void;
  /**
   * The tiles of a concept by the notes of this kind, made for those that have none yet. `null` when the tiles fit in memory, or
   * notes cannot be kept: `parts` is the way then.
   */
  notes?(concept: string, kind: NoteKind, ranges?: Ranges): Promise<Notes | null>;
}

/** What a pull can be given besides the source and the place to go on from. */
export interface PullOptions {
  /** Told after each share that was taken in, of the tiles this pull is after. */
  readonly progress?: ((now: { readonly done: number; readonly of: number }) => void) | undefined;
}

/**
 * What a pull brought. A tile that was refused or has to wait does not stop the others, so look at all three
 * lists.
 */
export interface Pulled {
  /** Records that were not held before. */
  readonly taken: number;
  /** Tiles that were turned away whole, and why. */
  readonly refused: readonly { readonly name: string; readonly why: string }[];
  /** Tiles that hold a record the door does not allow yet. The next pull asks for them again. */
  readonly waiting: readonly string[];
  /**
   * What this log takes and the source does not, so that finding none of it there says nothing. Absent
   * when the source does not say what it takes.
   */
  readonly lacks?: Lack;
  /** What to give the next pull from the same source, so that it asks only for what came since. */
  readonly place: Place;
}

/**
 * How far a log has read a source. It is plain JSON, and may be kept anywhere: one that no longer fits the
 * source or this log, after either was restored from a backup, costs a full list and misses nothing.
 */
export interface Place {
  /** The source's point, or `null` to be given everything. */
  readonly of: string | null;
  /** This log's own point when it had read that far. */
  readonly here: string | null;
  /** Names to ask for again: they could not be read yet, or were refused. */
  readonly again: readonly string[];
  /** What this log took by then. The place is good for this and for any interest it contains. */
  readonly interest: Takes;
}

/** What a write brought. The id tells it from the write of that number in a copy that went another way. */
interface Write {
  readonly id: string;
  readonly tiles?: readonly string[];
  /** Records that keys came for. */
  readonly keys?: readonly string[];
}

interface Since {
  readonly at: number;
  readonly tiles: string[];
  readonly keys: (readonly [number, readonly string[]])[];
}

/** The log as it stood at a point. */
export interface Past extends Required<
  Pick<Readable, 'parts' | 'partsAbout' | 'partsOf' | 'scan'>
> {
  /** The tiles that `parts` would give, not yet read. */
  found(concepts?: readonly string[], ranges?: Ranges): Promise<Named[]>;
  /** Its tiles not yet `seen`, as `Log.unread` gives a log's. */
  unread(seen: ReadonlySet<string>, concepts?: readonly string[]): AsyncIterable<Part>;
  /** The ids of its records. `orderOf` tells from them whether it contains what another device held. */
  ids(): Promise<Set<string>>;
}

/** A tile that is named and not read yet, with the rows to read in it. */
export interface Named {
  readonly id: string;
  readonly concept: string;
  readonly rows: readonly number[];
  /** Its bytes in the store. */
  readonly size: number;
}

/** What this device worked out about a tile. Never taken from a remote. */
interface Meta {
  readonly count: number;
  readonly size: number;
  /** For each packed number, its lowest and highest value here, or `null` when no record has one. */
  readonly zones: Readonly<Record<string, readonly [number, number] | null>>;
  /** Rows whose record another tile already gave. */
  readonly repeats: readonly number[];
  /** The tiles a cut made this one from. */
  readonly from: readonly string[];
}

/** What a source gave under a name, before anything in it was looked at. */
interface Arrived {
  readonly name: string;
  readonly bytes: Uint8Array;
}

/** A tile holds at most this many records, and about this many bytes. */
const MOST_RECORDS = 4096;
const MOST_BYTES = 1 << 20;
/** Decoded tiles kept at hand, by the size of their bytes. */
const CACHE = 64 << 20;
const FETCHES = 8;
/** How many tiles that came from elsewhere share a write, at most. */
const TAKEN_AT_ONCE = 256;
/** Numbered writes read at once. */
const READ = 500;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const utf8 = (x: unknown): Uint8Array => encoder.encode(JSON.stringify(x));
const parse = <T>(bytes: Uint8Array): T => JSON.parse(decoder.decode(bytes)) as T;
const NOTHING = new Uint8Array(0);

const key = (...parts: readonly string[]): string => parts.map(encodeURIComponent).join('/');
const under = (...parts: readonly string[]): string => `${key(...parts)}/`;
const passedBy = (name: string, interest: Interest): string => key('o', name, markOf(interest));
const numberKey = (n: number): string => key('n', String(n));
const pointOf = (n: number, w: Write): string => `${n}.${w.id}`;
const lastOf = (k: string): string => decodeURIComponent(k.slice(k.lastIndexOf('/') + 1));

const within = (x: unknown, [low, high]: Range): boolean =>
  typeof x === 'number' && (low === null || x >= low) && (high === null || x <= high);

/** Whether some record of the tile may fall in every range. */
const mayHold = (meta: Meta, ranges: Ranges): boolean =>
  Object.entries(ranges).every(([path, [low, high]]) => {
    if (!Object.hasOwn(meta.zones, path)) return true;
    const zone = meta.zones[path];
    return !!zone && (low === null || zone[1] >= low) && (high === null || zone[0] <= high);
  });

/** What a tile says of a row without putting its record together: whether the scan can want it. */
export const mayScan = (s: Scan): ((tile: Tile, at: number) => boolean) => {
  const [ids, entities] = [s.ids && new Set(s.ids), s.entities && new Set(s.entities)];
  return (tile, at) =>
    (!s.concepts || s.concepts.includes(tile.concept)) &&
    (!ids || ids.has(tile.ids[at] as string)) &&
    (!entities || entities.has(tile.entities[at] as string));
};

/**
 * Whether a row's numbers lie in all of these ranges. A row with no number at one of the paths does not pass.
 */
export const inRanges = (tile: Tile, at: number, ranges: Ranges): boolean =>
  Object.entries(ranges).every(([path, range]) => within(tile.value(path, at), range));

type Among = Pick<ReadonlySet<string>, 'has'> | null;

/**
 * A log whose records are kept as they are given, neither encrypted nor signed. It is PrismQL's store as
 * well. `PenLog.open` makes one when it is given no vault, and `SealedLog` is the one whose records can be
 * redacted.
 */
export class Log implements Store, Readable {
  /** Its records are open, where a `SealedLog`'s are encrypted and signed. */
  readonly sealed = false as const;
  /** This log as PrismQL's store. PrismQL takes the log itself and finds it. */
  readonly store: Store = this;
  /** PrismQL's `delete` needs a request in every log. */
  readonly endsAtRequest = true;
  private readonly watchers = new Set<() => void>();
  private readonly engine: Engine;
  private readonly door: LogOptions['door'];
  private readonly content: LogOptions['content'];
  readonly shapes: Shapes;
  private readonly filters: boolean;
  /** What this log takes from others, or `null` for everything. */
  readonly interest: Takes;
  private readonly wants: (tile: Tile) => boolean;
  private readonly cache: Cache<Tile>;
  private readonly memory: number;
  private readonly notebook: Notebook;
  private last: Promise<unknown> = Promise.resolve();
  /** The highest number known to be written, and whether it was the last when we looked. */
  private number = 0;
  private sure = false;
  /** The highest number that another program may have written. */
  private others = 0;
  /** For each tile, the write that brought it: known from the first time somebody asks for the past, up to `broughtTo`. */
  private readonly brought = new Map<string, number>();
  private broughtTo = 0;
  private readonly writes = new Together<ReadonlyMap<string, string>, undefined>(
    (given) => this.writeAll(given),
    MOST_RECORDS,
  );

  constructor(options: LogOptions) {
    this.engine = options.engine;
    this.door = options.door;
    this.content = options.content;
    this.shapes = options.shapes ?? {};
    this.filters = options.filters ?? true;
    this.interest = options.interest ? interestOf(options.interest) : null;
    this.wants = wantedBy(this.interest);
    this.memory = options.memory ?? CACHE;
    this.cache = new Cache(this.memory);
    this.notebook = new Notebook(this.engine, this.memory / 2);
  }

  // Writing.

  /**
   * Adds records, all or none. One already held is a no-op. A different record under a held id, or a
   * record the door refuses, is a `PenError`. Records given together share a tile, so give many. Calls
   * made while another is being written are written together, and each still succeeds or fails alone.
   */
  async append(records: readonly Rec[]): Promise<void> {
    const texts = new Map<string, string>();
    for (const r of records) {
      const text = textOf(r);
      const same = texts.get(r.id);
      if (same !== undefined && same !== text) throw conflict(r.id);
      if (same !== undefined) continue;
      const no = this.judged(JSON.parse(text) as Rec);
      if (no) throw no;
      texts.set(r.id, text);
    }
    if (texts.size > 0) await this.writes.add(texts, texts.size);
  }

  /** Why a record may not come in, by its door and then by what it holds, or `null`. What is refused for good comes first. */
  private judged(r: Rec): PenError | null {
    const no = unasked(r) ?? turnedAway(r.id, this.door(r));
    if (!this.content || OPEN.has(r.concept) || (no && !(no instanceof NotYetError))) return no;
    const { id, concept, entity, body } = r;
    let read: Content | null;
    let same: boolean;
    try {
      read = this.content(concept, { entity, body });
      same =
        read === null ||
        canonicalJson({ entity: read.entity, body: read.body }) === canonicalJson({ entity, body });
    } catch (e) {
      return new PenError(`${id} is refused: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (read === null) return no ?? new NotYetError(`${id} waits: ${concept} is not known here`);
    return same
      ? no
      : new PenError(
          `${id} is refused: ${concept} reads it as something else, so save what it reads`,
        );
  }

  /** Writes what several callers gave, in one write. One with a conflict fails, and the others do not. */
  private async writeAll(
    given: readonly ReadonlyMap<string, string>[],
  ): Promise<(undefined | Error)[]> {
    return this.exclusive(async () => {
      const held = await this.held([...new Set(given.flatMap((g) => [...g.keys()]))]);
      const taken = new Map<string, string>();
      const results = given.map((texts): undefined | Error => {
        const fresh: [string, string][] = [];
        for (const [id, text] of texts) {
          const have = held.get(id);
          const same = have === undefined ? taken.get(id) : textOf(have);
          if (same === undefined) fresh.push([id, text]);
          else if (same !== text) return conflict(id);
        }
        for (const [id, text] of fresh) taken.set(id, text);
        return undefined;
      });
      const byConcept = new Map<string, string[]>();
      for (const text of taken.values()) {
        const { concept } = JSON.parse(text) as Rec;
        const list = byConcept.get(concept);
        if (list) list.push(text);
        else byConcept.set(concept, [text]);
      }
      const tiles = [...byConcept]
        .flatMap(([concept, list]) => this.pack(concept, list))
        .map((made) => ({ made, tile: decodeTile(made.bytes, made.id) }));
      const entries = tiles.flatMap(({ made, tile }) => this.entriesOf(made, tile, new Set(), []));
      if (tiles.length > 0)
        await this.writeNumbered(entries, { tiles: tiles.map(({ made }) => made.id) });
      // What was written is soon read.
      for (const { made, tile } of tiles) this.cache.set(made.id, tile, made.bytes.length);
      return results;
    });
  }

  /** Writes entries with the next number, which says what they brought. */
  private async writeNumbered(entries: readonly Entry[], what: Omit<Write, 'id'>): Promise<void> {
    // Another program may have written since, and then the engine refuses the number and we look.
    const n = (this.sure ? this.number : await this.lastNumber()) + 1;
    let { tiles } = what;
    if (n === 1) {
      // A log from before writes had numbers: what it held counts as brought by the first.
      const old = (await this.engine.range(under('m'))).filter(
        ([, v]) => parse<Meta>(v).from.length === 0,
      );
      if (old.length > 0) tiles = [...old.map(([k]) => lastOf(k)), ...(tiles ?? [])];
    }
    const write: Write = {
      id: bytesToHex(randomKey().subarray(0, 16)),
      ...what,
      ...(tiles && { tiles }),
    };
    await this.engine.write([...entries, [numberKey(n), utf8(write)]]);
    this.number = n;
    this.sure = true;
    for (const changed of this.watchers) changed();
  }

  /** The number of the last write, or 0. Numbers have no gaps, so it is found by halving. */
  private async lastNumber(): Promise<number> {
    const holds = async (n: number): Promise<boolean> =>
      (await this.engine.read([numberKey(n)]))[0] !== null;
    let low = this.number;
    let step = 1;
    while (await holds(low + step)) {
      low += step;
      step *= 2;
    }
    let above = low + step;
    while (above - low > 1) {
      const middle = low + Math.floor((above - low) / 2);
      if (await holds(middle)) low = middle;
      else above = middle;
    }
    if (low > this.number) this.others = this.number = low;
    return low;
  }

  /**
   * Whether another program wrote something after the write with this number. It costs one look for the number after the last.
   * @internal
   */
  async isBehind(at: number): Promise<boolean> {
    await this.lastNumber();
    return this.others > at;
  }

  /** Changes with what is held, whichever program wrote it: every write that brings a record or a key has a number. */
  readonly mark = async (): Promise<string> => String(await this.lastNumber());

  /** The ids of the records that came after a mark, or `null` when a key came too, or a tile of them is not here. */
  async idsSince(mark: string): Promise<string[] | null> {
    const from = Number(mark);
    const writes = await this.writesOf(from, await this.lastNumber());
    if (writes.some((w) => w.keys !== undefined)) return null;
    const names = [...new Set(writes.flatMap((w) => w.tiles ?? []))];
    const away = names.filter((id) => !this.cache.get(id));
    const held = await this.engine.read(away.map((id) => key('t', id)));
    if (held.some((x) => x === null)) return null;
    return (await this.load(names)).flatMap((t) => [...t.ids]);
  }

  /** Calls `changed` after each write that came through this log, and gives a function that stops it. */
  readonly onChange = (changed: () => void): (() => void) => {
    this.watchers.add(changed);
    return () => void this.watchers.delete(changed);
  };

  readonly addedSince = async (mark: string): Promise<readonly Rec[] | null> => {
    const ids = await this.idsSince(mark);
    return ids && this.scan({ ids });
  };

  /** The writes after one number, up to another. */
  private async writesOf(after: number, upTo: number): Promise<Write[]> {
    const out: Write[] = [];
    for (let n = after + 1; n <= upTo; n += READ) {
      const keys = Array.from({ length: Math.min(READ, upTo - n + 1) }, (_, i) => numberKey(n + i));
      for (const [i, found] of (await this.engine.read(keys)).entries()) {
        if (!found) throw new TileError(`write ${n + i} is not held`);
        out.push(parse<Write>(found));
      }
    }
    return out;
  }

  /**
   * The number a point stands for, or `null` when it is not in this log's past.
   * @internal
   */
  async numberOf(point: string | null): Promise<number | null> {
    if (point === null) return 0;
    const n = Number(/^([1-9][0-9]{0,14})\./.exec(point)?.[1] ?? 0);
    if (n === 0) return null;
    const [found] = await this.engine.read([numberKey(n)]);
    return found && pointOf(n, parse<Write>(found)) === point ? n : null;
  }

  /** Learns which write brought each tile, up to this one. */
  private async bringUp(n: number): Promise<void> {
    const from = this.broughtTo;
    if (n <= from) return;
    for (const [i, { tiles = [] }] of (await this.writesOf(from, n)).entries())
      for (const tile of tiles) if (!this.brought.has(tile)) this.brought.set(tile, from + i + 1);
    this.broughtTo = Math.max(this.broughtTo, n);
  }

  /**
   * The number of the write that a point names. To ask for a point that is not in this log is an error.
   * @internal
   */
  async numberAt(point: string | null): Promise<number> {
    const n = await this.numberOf(point);
    if (n === null) throw new PenError(`${point} is not a point in this log`);
    return n;
  }

  /**
   * The number of the write that brought each of these records. One that is not held is left out.
   * @internal
   */
  async cameAt(ids: readonly string[]): Promise<Map<string, number>> {
    await this.bringUp(await this.lastNumber());
    const out = new Map<string, number>();
    for (const [i, found] of (await this.engine.read(ids.map((id) => key('r', id)))).entries()) {
      const n = found && this.brought.get(parse<[string, number]>(found)[0]);
      if (n) out.set(ids[i] as string, n);
    }
    return out;
  }

  /**
   * The records that the writes after a number brought, and those that keys came for.
   * @internal
   */
  async touchedSince(n: number): Promise<Rec[]> {
    const writes = await this.writesOf(n, await this.lastNumber());
    const tiles = await this.load([...new Set(writes.flatMap((w) => w.tiles ?? []))]);
    const ids = [...tiles.flatMap((t) => t.ids), ...writes.flatMap((w) => w.keys ?? [])];
    return this.scan({ ids: [...new Set(ids)] });
  }

  /**
   * Notes that keys came for these records, so that whoever follows the log looks at them again.
   * @internal
   */
  noteKeys(records: readonly string[]): Promise<number> {
    return this.exclusive(async () => {
      await this.writeNumbered([], { keys: records });
      return this.number;
    });
  }

  /**
   * The number of the last write, and what the writes after another number brought: tiles, and by the number of its write each
   * list of records that keys were named for.
   * @internal
   */
  async since(after: number | null): Promise<Since> {
    const at = await this.lastNumber();
    const writes = after === null ? [] : await this.writesOf(after, at);
    return {
      at,
      tiles: writes.flatMap((w) => w.tiles ?? []),
      keys: writes.flatMap((w, i) => (w.keys ? [[(after ?? 0) + i + 1, w.keys] as const] : [])),
    };
  }

  // Points in the log, and what it held at each.

  /** The point this log has reached, or `null` when nothing was written yet. It means nothing to another log. */
  async point(): Promise<string | null> {
    return this.pointAt(await this.lastNumber());
  }

  /**
   * The point of the write with this number.
   * @internal
   */
  async pointAt(n: number): Promise<string | null> {
    const [last] = await this.writesOf(Math.max(0, n - 1), n);
    return last ? pointOf(n, last) : null;
  }

  /**
   * Names the point this log has reached, and gives it. Nothing is copied: tiles never change, so the
   * snapshot and the log share them. A name is given once.
   */
  async snapshot(name: string): Promise<string | null> {
    const point = await this.point();
    await this.engine.write([[key('s', name), utf8(point)]]);
    return point;
  }

  /** Every snapshot's point, by its name. */
  async snapshots(): Promise<Map<string, string | null>> {
    const all = await this.engine.range(under('s'));
    return new Map(all.map(([k, v]) => [lastOf(k), parse<string | null>(v)]));
  }

  /**
   * The log as it stood at a point: the records held here by then, and none that came after. Its reading
   * goes on unchanged while the log is written to and cut.
   */
  async asOf(point: string | null): Promise<Past> {
    const n = await this.numberAt(point);
    await this.bringUp(n);
    const among: Among = { has: (tile) => (this.brought.get(tile) ?? Infinity) <= n };
    return {
      parts: (concepts, ranges, clues) => this.partsIn(among, concepts, ranges, clues),
      found: (concepts, ranges) => this.foundIn(among, concepts, ranges),
      unread: (seen, concepts) => this.unreadIn(among, seen, concepts),
      partsAbout: (concept, entities) => this.partsAboutIn(among, concept, entities),
      partsOf: (ids) => this.partsOfIn(among, ids),
      scan: (s) => this.scanIn(among, s),
      ids: async () =>
        new Set(
          (await this.partsIn(among)).flatMap(({ tile, rows }) =>
            rows.map((at) => tile.ids[at] as string),
          ),
        ),
    };
  }

  /**
   * Packs a concept's small tiles into large ones, in the order of their stamps. No record is added
   * and nothing is erased: the small tiles stay, marked as covered, and are no longer read in a scan.
   */
  async cut(concept: string): Promise<void> {
    const small = (await this.live([concept]))
      .filter(({ meta }) => meta.count < MOST_RECORDS / 2 && meta.size < MOST_BYTES / 2)
      .map((x) => ({ ...x, from: x.meta.zones['@stamp']?.[0] ?? 0 }))
      .sort((a, b) => a.from - b.from || (a.id < b.id ? -1 : 1));
    // A large log is packed some at a time: a write is whole or not at all, and an engine takes only so much in one.
    for (let i = 0; i < small.length;) {
      const some: string[] = [];
      for (let size = 0; i < small.length && (some.length < 2 || size < CUT_AT_ONCE); i++) {
        const { id, meta } = small[i] as (typeof small)[number];
        some.push(id);
        size += meta.size;
      }
      await this.cutThese(concept, new Set(some));
    }
  }

  private async cutThese(concept: string, some: ReadonlySet<string>): Promise<void> {
    await this.exclusive(async () => {
      // Read again, since another write may have packed them meanwhile.
      const all = (await this.live([concept])).filter(({ id }) => some.has(id));
      if (all.length < 2) return;
      const texts: string[] = [];
      for (const { tile, rows } of await this.open(all))
        for (const at of rows) texts.push(textOf(tile.record(at)));
      const packed = this.pack(concept, texts);
      if (packed.length >= all.length) return;
      // What is left over can come out as the very tile it was, which then stays as it is. One with repeats
      // would not do, since it leaves records to a tile that is packed here.
      const same = new Set(all.filter((x) => x.meta.repeats.length === 0).map((x) => x.id));
      const small = all.filter((x) => !same.has(x.id) || packed.every((y) => y.id !== x.id));
      const tiles = packed.filter((x) => !same.has(x.id));
      const from = small.map((x) => x.id);
      const metas = await this.engine.read(tiles.map(({ id }) => key('m', concept, id)));
      // One of them is here already, with repeats of its own. The next records change what is packed.
      if (metas.some((m) => m !== null)) return;
      const seen = await this.engine.read(tiles.map(({ id }) => key('x', id)));
      const entries: Entry[] = tiles.flatMap(({ id, bytes }, i) => [
        [key('t', id), bytes] as const,
        ...this.filterFor(id, decodeTile(bytes)),
        ...(seen[i] ? [] : [[key('x', id), NOTHING] as const]),
        [
          key('m', concept, id),
          utf8(this.metaOf(decodeTile(bytes), bytes.length, [], from)),
        ] as const,
      ]);
      const covers = utf8(tiles.map((x) => x.id));
      for (const id of from) entries.push([key('v', concept, id), covers]);
      await this.engine.write(entries);
    });
  }

  // Reading.

  scan(s: LogScan): Promise<Rec[]> {
    return this.scanIn(null, s);
  }

  /** `among` holds the tiles that had come by a point in the past. Without it the log is read as it is now. */
  private async scanIn(among: Among, s: LogScan): Promise<Rec[]> {
    const lists = [s.ids, s.targets, s.entities, s.concepts];
    if (lists.some((x) => x?.length === 0)) return [];
    const ranges = s.ranges ?? {};
    const may = mayScan(s);
    const keep = (tile: Tile, at: number, out: Rec[]): void => {
      if (!may(tile, at) || !inRanges(tile, at, ranges)) return;
      const r = tile.record(at);
      if (inScan(s, r)) out.push(r);
    };
    const out: Rec[] = [];
    const ids = await this.idsOf(s);
    if (ids === null) {
      for (const { tile, rows } of await this.partsIn(among, s.concepts, ranges))
        for (const at of rows) keep(tile, at, out);
    } else {
      for (const [tile, places] of await this.places(ids, among))
        for (const at of places) keep(tile, at, out);
    }
    return out;
  }

  /** The tiles to read for these concepts (all of them when absent), without those the ranges rule out. */
  parts(concepts?: readonly string[], ranges?: Ranges, clues?: readonly Clue[]): Promise<Part[]> {
    return this.partsIn(null, concepts, ranges, clues);
  }

  private async partsIn(
    among: Among,
    concepts?: readonly string[],
    ranges: Ranges = {},
    clues: readonly Clue[] = [],
  ): Promise<Part[]> {
    const found = (await this.live(concepts, among)).filter(({ meta }) => mayHold(meta, ranges));
    if (clues.length === 0) return this.open(found);
    // A tile in memory is quicker to search than its filter is to read.
    const away = found.filter(({ id }) => !this.cache.get(id)).map(({ id }) => id);
    const filters = await this.engine.read(away.map((id) => key('f', id)));
    const without = new Set(
      away.filter((_, i) => filters[i] && !mayMatch(filters[i] as Uint8Array, clues)),
    );
    return this.open(found.filter(({ id }) => !without.has(id)));
  }

  /** As `Past.found`, of the log as it is now. */
  found(concepts?: readonly string[], ranges?: Ranges): Promise<Named[]> {
    return this.foundIn(null, concepts, ranges);
  }

  private async foundIn(
    among: Among,
    concepts?: readonly string[],
    ranges: Ranges = {},
  ): Promise<Named[]> {
    return (await this.live(concepts, among))
      .filter(({ meta }) => mayHold(meta, ranges))
      .map(({ id, concept, meta }) => ({ id, concept, rows: rowsBut(meta), size: meta.size }));
  }

  async notes(concept: string, kind: NoteKind, ranges?: Ranges): Promise<Notes | null> {
    const found = await this.found([concept], ranges);
    if (found.reduce((n, x) => n + x.size, 0) <= this.memory) return null;
    const locks = found.map(({ id }) => plainLock(id));
    const firsts = await this.notebook.first(locks, kind.name);
    const tiles: Noted[] = [];
    for (const [i, { id, rows }] of found.entries()) {
      let first = firsts[i];
      if (!first) {
        // One after another, so that no more than one is held beside those at hand.
        const [tile] = await this.load([id]);
        const made = kind.make(tile as Tile);
        await this.notebook.write(locks[i] as Lock, kind.name, made);
        first = made[0] as Uint8Array;
      }
      tiles.push({ id, rows, first });
    }
    return {
      tiles,
      read: async (asked) => {
        const notes = await this.notebook.read(
          asked.map(([tile, at]) => [plainLock(tile), at]),
          kind.name,
        );
        if (notes.some((x) => !x)) throw new TileError('a note is named and not held');
        return notes as Uint8Array[];
      },
    };
  }

  /** These tiles, by their ids. */
  tiles(ids: readonly string[]): Promise<Tile[]> {
    return this.load(ids);
  }

  /** The tiles not yet `seen`, by id and one at a time: what a copy kept elsewhere has yet to take in. */
  unread(seen: ReadonlySet<string>, concepts?: readonly string[]): AsyncGenerator<Part> {
    return this.unreadIn(null, seen, concepts);
  }

  private async *unreadIn(
    among: Among,
    seen: ReadonlySet<string>,
    concepts?: readonly string[],
  ): AsyncGenerator<Part> {
    for (const found of await this.live(concepts, among))
      if (!seen.has(found.id)) yield* await this.open([found]);
  }

  /** Where these records are, for a reader that knows their ids. A record not held is left out. */
  partsOf(ids: readonly string[]): Promise<Part[]> {
    return this.partsOfIn(null, ids);
  }

  private async partsOfIn(among: Among, ids: readonly string[]): Promise<Part[]> {
    return [...(await this.places([...new Set(ids)], among))].map(([tile, rows]) => ({
      tile,
      rows,
    }));
  }

  partsAbout(concept: string, entities: readonly string[]): Promise<Part[] | null> {
    return this.partsAboutIn(null, concept, entities);
  }

  private async partsAboutIn(
    among: Among,
    concept: string,
    entities: readonly string[],
  ): Promise<Part[] | null> {
    const ids = await this.idsOf({ concepts: [concept], entities });
    if (!ids) return null;
    const all = (await this.live([concept], among)).reduce((n, { meta }) => n + meta.count, 0);
    if (ids.length * FEW > all) return null;
    return (await this.partsOfIn(among, ids)).map((p) => ({
      ...p,
      rows: [...p.rows].sort((a, b) => a - b),
    }));
  }

  /** The ids an index names for the scan, or `null` when only the concepts narrow it. None names the empty entity. */
  private async idsOf(s: Scan): Promise<string[] | null> {
    if (s.ids) return [...new Set(s.ids)];
    if (!s.targets && s.entities?.includes('')) return null;
    const prefixes =
      s.targets?.map((t) => under('l', t)) ??
      s.entities?.flatMap((e) => s.concepts?.map((c) => under('e', e, c)) ?? [under('e', e)]);
    if (!prefixes) return null;
    const found = await Promise.all([...new Set(prefixes)].map((p) => this.engine.range(p)));
    return [...new Set(found.flat().map(([k]) => lastOf(k)))];
  }

  /** Where these records are: the tile, and the rows in it. */
  private async places(ids: readonly string[], among: Among = null): Promise<Map<Tile, number[]>> {
    const byTile = new Map<string, number[]>();
    for (const found of await this.engine.read(ids.map((id) => key('r', id)))) {
      if (!found) continue;
      const [tile, at] = parse<[string, number]>(found);
      if (among && !among.has(tile)) continue;
      const rows = byTile.get(tile);
      if (rows) rows.push(at);
      else byTile.set(tile, [at]);
    }
    const tiles = await this.load([...byTile.keys()]);
    return new Map(tiles.map((t) => [t, byTile.get(t.id) as number[]]));
  }

  private async held(ids: readonly string[]): Promise<Map<string, Rec>> {
    const out = new Map<string, Rec>();
    for (const [tile, rows] of await this.places(ids))
      for (const at of rows) out.set(tile.ids[at] as string, tile.record(at));
    return out;
  }

  /** The tiles whose records no larger tile covers. */
  private async live(
    concepts?: readonly string[],
    among: Among = null,
  ): Promise<{ id: string; concept: string; meta: Meta }[]> {
    const read = async (letter: string): Promise<Entry[]> =>
      (
        await Promise.all(
          concepts
            ? [...new Set(concepts)].map((c) => this.engine.range(under(letter, c)))
            : [this.engine.range(under(letter))],
        )
      ).flat();
    const all = (await read('m')).map(([k, v]) => ({
      id: lastOf(k),
      concept: decodeURIComponent(k.split('/')[1] as string),
      meta: parse<Meta>(v),
    }));
    const covers = await read('v');
    const byId = new Map(all.map((x) => [x.id, x.meta]));
    // A tile that a cut made since is as good, when every record in it had come by then.
    const had = new Map<string, boolean>();
    const inTime = (id: string): boolean => {
      let yes = had.get(id);
      if (yes === undefined) {
        const from = byId.get(id)?.from ?? [];
        yes = among === null || among.has(id) || (from.length > 0 && from.every(inTime));
        had.set(id, yes);
      }
      return yes;
    };
    const metas = all.filter(({ id }) => inTime(id));
    const known = new Set(metas.map(({ id }) => id));
    // A cut made between the two reads names tiles the first did not see, so its marks wait.
    const covered = new Set(
      covers
        .filter(([, v]) => parse<string[]>(v).every((id) => known.has(id)))
        .map(([k]) => lastOf(k)),
    );
    return metas.filter(({ id }) => !covered.has(id));
  }

  private async open(found: readonly { id: string; meta: Meta }[]): Promise<Part[]> {
    const tiles = await this.load(found.map((x) => x.id));
    return tiles.map((tile, i) => {
      const { repeats } = (found[i] as { meta: Meta }).meta;
      return { tile, rows: rowsBut({ count: tile.count, repeats }) };
    });
  }

  private async load(ids: readonly string[]): Promise<Tile[]> {
    const at = new Map<string, Tile>();
    for (const id of ids) {
      const hit = this.cache.get(id);
      if (hit) at.set(id, hit);
    }
    const missing = ids.filter((id) => !at.has(id));
    const bytes = missing.length ? await this.engine.read(missing.map((id) => key('t', id))) : [];
    missing.forEach((id, i) => {
      const found = bytes[i];
      if (!found) throw new TileError(`tile ${id} is named and not held`);
      const tile = decodeTile(found, id);
      at.set(id, tile);
      this.cache.set(id, tile, found.length);
    });
    return ids.map((id) => at.get(id) as Tile);
  }

  // Sharing.

  /** Sends the remote every tile whose records it may lack. Safe to repeat, and to stop halfway. */
  async push(remote: Remote): Promise<{ readonly sent: number }> {
    const there = new Set(await remote.list());
    const mine = await this.unsent((id) => there.has(remote.nameOf(id)));
    await each(mine, async (id) => remote.put(id, await this.bytesOf(id)));
    return { sent: mine.length };
  }

  /**
   * The tiles whose records a store with these may lack, in the order of their names as in the crate.
   * @internal
   */
  async unsent(there: (tile: string) => boolean): Promise<string[]> {
    const all = new Map(
      (await this.engine.range(under('m'))).map(([k, v]) => [lastOf(k), parse<Meta>(v)] as const),
    );
    // A tile made by a cut says nothing new once the tiles it was made from have been sent.
    const known = (id: string): boolean => {
      const from = all.get(id)?.from ?? [];
      return there(id) || (from.length > 0 && from.every(known));
    };
    return (await this.live()).flatMap(({ id }) => (known(id) ? [] : [id])).sort();
  }

  /** @internal */
  async bytesOf(id: string): Promise<Uint8Array> {
    const [bytes] = await this.engine.read([key('t', id)]);
    if (!bytes) throw new TileError(`tile ${id} is named and not held`);
    return bytes;
  }

  /**
   * The last tile that came, and the point of the last write, which may have brought only keys.
   * @internal
   */
  async newest(): Promise<{ readonly tile: string | null; readonly point: string | null }> {
    const last = await this.lastNumber();
    for (let n = last; n > 0; n -= READ)
      for (const { tiles = [] } of (await this.writesOf(Math.max(0, n - READ), n)).reverse())
        if (tiles.length > 0)
          return { tile: tiles.at(-1) as string, point: await this.pointAt(last) };
    return { tile: null, point: await this.pointAt(last) };
  }

  /**
   * Notes the names under which a mailbox has tiles that are held here, so that they are not fetched back, and what is on
   * sheets of its keys.
   * @internal
   */
  noteSent(names: readonly string[], sheets: ReadonlyMap<string, Uint8Array>): Promise<void> {
    const notes: Entry[] = [
      ...names.map((name) => [key('x', name), NOTHING] as const),
      ...[...sheets].map(([name, on]) => [key('h', name), on] as const),
    ];
    return this.exclusive(async () => {
      // Some are noted already when another mailbox takes the place of the one they were sent to.
      const held = await this.engine.read(notes.map(([name]) => name));
      const fresh = notes.filter((_, i) => held[i] === null);
      if (fresh.length > 0) await this.engine.write(fresh);
    });
  }

  /**
   * What was noted of these sheets, or `null` for one that was not.
   * @internal
   */
  async onSheets(names: readonly string[]): Promise<(Uint8Array | null)[]> {
    return [...(await this.engine.read(names.map((name) => key('h', name))))];
  }

  /**
   * This log as a source for another device, which asks for what follows the point it last had. The app
   * carries the questions and answers between the two, and decides who may ask.
   */
  served(): TileSource & Required<Pick<TileSource, 'since'>> {
    return {
      nameOf: (tile) => tile,
      list: () => this.namesFor(null),
      get: async (name) => (await this.engine.read([key('t', name)]))[0] ?? null,
      since: async (after, interest = null): Promise<Tail> => {
        const takes = this.interest;
        const upTo = await this.point();
        const from = after === null ? null : await this.numberOf(after);
        // Listed after the point was read, so what comes in between is named twice and not missed.
        if (from === null)
          return { names: await this.namesFor(interest), upTo, whole: true, takes };
        const last = (await this.numberOf(upTo)) as number;
        const names = (await this.writesOf(from, Math.max(from, last))).flatMap(
          (w) => w.tiles ?? [],
        );
        return { names: await this.namesFor(interest, names), upTo, whole: false, takes };
      },
    };
  }

  /** The tiles with something in them that an interest takes, of those given or of all to be read now. */
  private async namesFor(interest: Takes, given?: readonly string[]): Promise<string[]> {
    if (!interest) return [...(given ?? (await this.live()).map(({ id }) => id))];
    const { concepts = [], entities = [], targets = [] } = interest;
    const ids = await Promise.all([this.idsOf({ entities }), this.idsOf({ targets })]);
    // Of those given each is looked at, and so is every one when no index says which are wanted.
    if (given || ids.includes(null)) {
      const wanted = wantedBy(interest);
      const out: string[] = [];
      const names = given ?? (await this.live()).map(({ id }) => id);
      for (let i = 0; i < names.length; i += FETCHES)
        for (const tile of await this.load(names.slice(i, i + FETCHES)))
          if (wanted(tile)) out.push(tile.id);
      return out;
    }
    const about = await this.places([...new Set(ids.flatMap((x) => x ?? []))]);
    const whole = await this.live(concepts);
    return [...new Set([...whole.map(({ id }) => id), ...[...about.keys()].map((t) => t.id)])];
  }

  /**
   * Takes every tile this device has not seen: a union, so devices that pull from each other in any
   * order come to hold the same records. A tile is taken whole or refused whole. With the `place` that the
   * last pull from this source gave, only what came since is asked for.
   *
   * The newest come first, so that a new device has something to show early. Where the door lets some wait for what is
   * older, the rest is taken from the oldest on, and those that waited are asked for once more.
   */
  pull(remote: TileSource, place?: Place, options: PullOptions = {}): Promise<Pulled> {
    return this.pullInShares(remote, place, options, (take) => take());
  }

  /** @internal Each share is taken in by `share`, and nothing else is done in it: no wait for the source. */
  async pullInShares(
    remote: TileSource,
    place: Place | undefined,
    { progress }: PullOptions,
    share: (take: () => Promise<void>) => Promise<void>,
  ): Promise<Pulled> {
    const { interest } = this;
    const fits =
      place !== undefined &&
      coversAll(place.interest, interest) &&
      (await this.numberOf(place.here)) !== null;
    const tail: Tail = remote.since
      ? await remote.since(fits ? place.of : null, interest)
      : { names: await remote.list(), upTo: null, whole: true };
    const names = [...new Set([...(tail.whole ? [] : (place?.again ?? [])), ...tail.names])];
    const again = new Set<string>();
    const seen = await this.engine.read(names.map((n) => key('x', n)));
    // Looked into before, and nothing in it was wanted.
    const passed = interest ? await this.engine.read(names.map((n) => passedBy(n, interest))) : [];
    const refused: { name: string; why: string }[] = [];
    const waiting = new Set<string>();
    let taken = 0;
    let arrived: Arrived[] = [];
    let size = 0;
    const no = (name: string, why: PenError | TileError): void => {
      if (why instanceof NotYetError) waiting.add(name);
      else refused.push({ name, why: why.message });
      again.add(name);
    };
    /** Takes what has arrived so far, together. */
    const keep = async (): Promise<void> => {
      const some = arrived;
      arrived = [];
      size = 0;
      if (some.length === 0) return;
      await share(async () => {
        (await this.take(some, remote)).forEach((result, i) => {
          const { name } = some[i] as Arrived;
          open.delete(name);
          if (typeof result === 'number') taken += result;
          else no(name, result);
        });
      });
      told();
    };
    const wanted = names.filter((_, i) => !seen[i] && !passed[i]);
    /** Those that nothing more is to be done for. */
    const open = new Set(wanted);
    const told = (): void => progress?.({ done: wanted.length - open.size, of: wanted.length });
    const left = [...wanted];
    const newestFirst = function* (): Generator<string> {
      while (left.length > 0) yield (waiting.size > 0 ? left.shift() : left.pop()) as string;
    };
    const ask = (from: Iterable<string>): Promise<void> =>
      each(from, async (name) => {
        let bytes: Uint8Array | null;
        try {
          bytes = await remote.get(name);
        } catch (e) {
          if (!(e instanceof PenError || e instanceof TileError)) throw e;
          no(name, e);
          return;
        }
        if (!bytes) {
          again.add(name); // Listed, and not readable yet.
          return;
        }
        arrived.push({ name, bytes });
        size += bytes.length;
        if (arrived.length >= TAKEN_AT_ONCE || size >= MOST_BYTES) await keep();
      });
    try {
      await ask(newestFirst());
      await keep();
      // What they waited for may have come after them. Each round lets in one at least, or is the last.
      for (let before = 0; waiting.size > 0 && taken > before;) {
        before = taken;
        const once = wanted.filter((name) => waiting.has(name));
        for (const name of once) again.delete(name);
        waiting.clear();
        await ask(once);
        await keep();
      }
      // Some were listed and could not be read, so nothing was said of them.
      if (open.size > 0) progress?.({ done: wanted.length, of: wanted.length });
    } finally {
      // Also when the source fails halfway: what came may hold a redaction.
      await keep();
    }
    const here = await this.point();
    return {
      taken,
      refused,
      waiting: [...waiting].sort(),
      ...(tail.takes !== undefined && { lacks: lackOf(interest, tail.takes) }),
      place: { of: tail.upTo, here, again: [...again].sort(), interest },
    };
  }

  /**
   * Takes tiles that arrived together in one write, since each write waits for the disk. Each is still
   * taken or refused alone: the results are the number of new records, or why there are none.
   */
  private async take(
    arrived: readonly Arrived[],
    remote: TileSource,
  ): Promise<(number | PenError | TileError)[]> {
    const results: (number | PenError | TileError)[] = arrived.map(() => 0);
    const good: { at: number; name: string; bytes: Uint8Array; tile: Tile; records: Rec[] }[] = [];
    const mayFail = (at: number, work: () => void): void => {
      try {
        work();
      } catch (e) {
        if (!(e instanceof PenError || e instanceof TileError)) throw e;
        results[at] = e;
      }
    };
    const unwanted: string[] = [];
    arrived.forEach(({ name, bytes }, at) =>
      mayFail(at, () => {
        const tile = decodeTile(bytes);
        if (remote.nameOf(tile.id) !== name && !remote.mayName?.(tile.id, name))
          throw new TileError(`the bytes named ${name} are tile ${tile.id}`);
        if (this.interest && !this.wants(tile)) {
          unwanted.push(passedBy(name, this.interest));
          return;
        }
        const records = Array.from({ length: tile.count }, (_, i) => tile.record(i));
        for (const r of records) {
          const why = unfit(r);
          if (why !== null) throw new TileError(why);
        }
        good.push({ at, name, bytes, tile, records });
      }),
    );
    if (unwanted.length > 0) await this.passOver(unwanted);
    if (good.length === 0) return results;

    const ids = [...new Set(good.flatMap(({ tile }) => tile.ids))];
    const known = await this.held(ids);
    const welcome = good.filter(({ at, records }) => {
      mayFail(at, () => {
        let later: NotYetError | null = null;
        for (const r of records) {
          // Packed again by another device, it passed the door when it first came.
          const have = known.get(r.id);
          if (have && textOf(have) === textOf(r)) continue;
          const no = this.judged(r);
          // Looked at to the end: a record that is refused for good refuses the tile for good.
          if (no instanceof NotYetError) later ??= no;
          else if (no) throw no;
        }
        if (later) throw later;
      });
      return results[at] === 0;
    });
    if (welcome.length === 0) return results;

    return this.exclusive(async () => {
      const out = [...results];
      const seen = await this.engine.read(welcome.map(({ tile }) => key('x', tile.id)));
      const texts = new Map([...(await this.held(ids))].map(([id, r]) => [id, textOf(r)]));
      const written = new Set<string>();
      const entries: Entry[] = [];
      const tiles: string[] = [];
      welcome.forEach(({ at, name, bytes, tile, records }, i) => {
        const { id } = tile;
        const mark = (): void => {
          if (name !== id) entries.push([key('x', name), NOTHING]);
        };
        if (seen[i] || written.has(id)) return mark();
        const now = records.map(textOf);
        const repeats = new Set<number>();
        for (const [row, r] of records.entries()) {
          const have = texts.get(r.id);
          if (have === undefined) continue;
          if (have !== now[row]) {
            out[at] = conflict(r.id);
            return;
          }
          repeats.add(row);
        }
        written.add(id);
        mark();
        if (repeats.size === tile.count) {
          entries.push([key('x', id), NOTHING]);
          return;
        }
        records.forEach((r, row) => texts.set(r.id, now[row] as string));
        entries.push(...this.entriesOf({ id, bytes }, tile, repeats, []));
        tiles.push(id);
        out[at] = tile.count - repeats.size;
      });
      if (tiles.length > 0) await this.writeNumbered(entries, { tiles });
      else if (entries.length > 0) await this.engine.write(entries);
      return out;
    });
  }

  /** Notes that tiles had nothing for this log, so that a source that is listed whole is not read again. */
  private passOver(notes: readonly string[]): Promise<void> {
    return this.exclusive(async () => {
      const held = await this.engine.read(notes);
      const fresh = notes.filter((_, i) => held[i] === null);
      if (fresh.length > 0) await this.engine.write(fresh.map((note) => [note, NOTHING]));
    });
  }

  // Tiles and their entries.

  private pack(concept: string, texts: readonly string[]): EncodedTile[] {
    const shape = this.shapes[concept] ?? {};
    const rows = texts
      .map((text) => {
        const rec = JSON.parse(text) as Rec;
        return { size: sizeIn(text.length, rec), rec };
      })
      .sort((a, b) => a.rec.stamp - b.rec.stamp || (a.rec.id < b.rec.id ? -1 : 1));
    const out: EncodedTile[] = [];
    let now: Rec[] = [];
    let size = 0;
    for (const row of rows) {
      if (now.length === MOST_RECORDS || (now.length > 0 && size + row.size > MOST_BYTES)) {
        out.push(packTile(now, shape));
        now = [];
        size = 0;
      }
      now.push(row.rec);
      size += row.size;
    }
    if (now.length > 0) out.push(packTile(now, shape));
    return out;
  }

  private readonly filterFor = (id: string, tile: Tile): Entry[] =>
    this.filters ? [[key('f', id), filterOf(bodiesOf(tile))]] : [];

  private entriesOf(
    { id, bytes }: EncodedTile,
    tile: Tile,
    repeats: ReadonlySet<number>,
    from: readonly string[],
  ): Entry[] {
    const out: Entry[] = [
      [key('t', id), bytes],
      [key('x', id), NOTHING],
      ...this.filterFor(id, tile),
      [key('m', tile.concept, id), utf8(this.metaOf(tile, bytes.length, [...repeats], from))],
    ];
    tile.ids.forEach((record, at) => {
      if (repeats.has(at)) return;
      out.push([key('r', record), utf8([id, at])]);
      // What is sealed names no entity here, and would add an entry that says nothing. Rust adds none either.
      const entity = tile.entities[at] as string;
      if (entity !== '') out.push([key('e', entity, tile.concept, record), NOTHING]);
      for (const link of new Set(tile.refs(at).map((x) => key('l', x.target, x.role, record))))
        out.push([link, NOTHING]);
    });
    return out;
  }

  private metaOf(
    tile: Tile,
    size: number,
    repeats: readonly number[],
    from: readonly string[],
  ): Meta {
    const shape = this.shapes[tile.concept] ?? {};
    const paths = Object.keys(shape).filter((p) => shape[p] === 'int' || shape[p] === 'real');
    const zones: Record<string, readonly [number, number] | null> = {};
    for (const path of ['@stamp', ...paths]) {
      let low = Infinity;
      let high = -Infinity;
      for (let at = 0; at < tile.count; at++) {
        const x = tile.value(path, at);
        if (typeof x !== 'number') continue;
        if (x < low) low = x;
        if (x > high) high = x;
      }
      zones[path] = low <= high ? [low, high] : null;
    }
    return { count: tile.count, size, zones, repeats, from };
  }

  /**
   * One write at a time here. Another program on the same store may still write first, which the
   * engine refuses with a `PenError`: the work is then done again from what is held now, and a
   * conflict that is real comes back the same.
   */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.last.then(async () => {
      for (let tries = 0; ; tries++) {
        try {
          return await work();
        } catch (e) {
          if (!(e instanceof PenError) || e instanceof Conflict || tries === 4) throw e;
          this.sure = false;
        }
      }
    });
    this.last = mine.catch(() => undefined);
    return mine;
  }
}

/** About how many bytes of small tiles are packed in one write. */
const CUT_AT_ONCE = 32 << 20;

/** Entries copied in one write. */
const COPIED = 500;

/**
 * Copies a log's whole store into another engine, such as from the one an app came with to one chosen
 * later. Stop writing to the old store first. Safe to repeat after it was cut short: what is there is
 * left, and an entry that differs is a `PenError`. The old store is not touched, and a `SealedLog`'s keys
 * are in its vault, which stays where it is.
 */
export async function copyStore(from: Engine, to: Engine): Promise<{ readonly copied: number }> {
  const hex = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));
  // Tiles are the bulk, so they are read a share at a time. What says that a tile is held comes last.
  const shares = [
    ...['t', 'b'].flatMap((l) =>
      hex.map((h) => () => from.share?.(l, h) ?? from.range(`${l}/${h}`)),
    ),
    ...['x/', 'f/', 'r/', 'e/', 'l/', 'm/', 'v/', 'n/', 's/', 'o/'].map(
      (prefix) => () => from.range(prefix),
    ),
  ];
  let copied = 0;
  for (const share of shares) {
    const all = await share();
    for (let i = 0; i < all.length; i += COPIED) {
      const some = all.slice(i, i + COPIED);
      const there = await to.read(some.map(([k]) => k));
      const missing = some.filter(([k, v], j) => {
        const have = there[j];
        if (!have) return true;
        if (have.length !== v.length || !have.every((b, n) => b === v[n]))
          throw new PenError(`${k} is something else in the other store`);
        return false;
      });
      if (missing.length > 0) await to.write(missing);
      copied += missing.length;
    }
  }
  return { copied };
}

class Conflict extends PenError {}
const conflict = (id: string): PenError =>
  new Conflict(`id ${id} already holds a different record`);

async function each<T>(items: Iterable<T>, work: (item: T) => Promise<void>): Promise<void> {
  const queue = items[Symbol.iterator]() as IterableIterator<T>;
  await Promise.all(
    Array.from({ length: FETCHES }, async () => {
      for (const item of queue) await work(item);
    }),
  );
}
