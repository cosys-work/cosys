/**
 * One person's own devices, passing a log to each other through a store that none of them has to trust
 *. It keeps two things, both sealed under a key that only those devices have:
 *
 * - **tiles**, under the names and bytes that `encrypted` gives them;
 * - **key sheets**, each with the keys of some records. A sheet never changes. When one of its records is redacted, a
 *   sheet without that key is put beside it and the old one is removed, so the key leaves the store too.
 *
 * `mailbox.rs` in the crate is the same, step for step: a device in either language leaves the same bytes, in the same
 * order, and can go on with what the other left. `vectors/mailbox-steps.json` holds both to it.
 *
 * The keeper sees how many tiles and sheets there are, their sizes and when they came. One that kept a copy of a removed
 * sheet still cannot open it. Whoever has both that copy and the person's key can.
 *
 * The key is either one that the devices were given, or one that they hand to each other, so that a device that is out
 * reads nothing newer (`ring.ts`).
 *
 * @module
 */

import { bytesToHex, hexToBytes, KEY_BYTES, sha256Hex } from '@cosys/crypto';

import type { Place, Pulled, PullOptions } from './log.ts';
import { coverOf, type Cover, type Tail, type TileSource } from './remote.ts';
import { isHandOver, Ring, type Device } from './ring.ts';

/** What the name of a key sheet begins with. A tile's name is hex and never has it. */
export const SHEET = 'k-';
/** Whose mailbox it is, kept under a name of its own. */
const OWNER = 'owner';
/**
 * After this many calls of `sync` the mailbox is compared whole again. Its keeper may have put it back as it was some time
 * ago, and nothing in a listing of what is new says so.
 */
const COMPARED_EACH = 100;
/** Keys in one sheet, at most. */
export const ON_A_SHEET = 1024;
/** How many bytes of a step are noted for each key of a sheet. Two that begin alike cost a sheet that is read for nothing. */
const FIRST = 8;
/** A step's id and its key, one after the other. */
const PAIR = 32 + KEY_BYTES;

/** A store that keeps bytes under names and can forget them: `couchKeeper`, `s3Keeper`, or one of the app's. */
export interface Keeper {
  list(): Promise<string[]>;
  /** The names that came after a point and are still there. One that keeps no such order leaves this out and is listed whole. */
  since?(after: string | null): Promise<Tail>;
  get(name: string): Promise<Uint8Array | null>;
  /** Whether it has the name. Every sync asks it once, so one that can say so without sending the bytes should. */
  has?(name: string): Promise<boolean>;
  /** Keeps bytes under a name. The same name is only ever given the same bytes, so writing it again changes nothing. */
  put(name: string, bytes: Uint8Array): Promise<void>;
  /** Forgets a name and its bytes. One that is not there is no error. */
  remove(name: string): Promise<void>;
}

/** How far a log has read a mailbox. It is plain JSON. As with a `Place`, losing it costs a full read and misses nothing. */
export interface Reached {
  readonly place: Place;
  /** Sheets to read again, since a record they name was not held yet. */
  readonly sheets: readonly string[];
  /**
   * Sheets that need not be read when they are next listed: those that this device left itself, and for a mailbox
   * that is listed whole each time, those it has read.
   */
  readonly known: readonly string[];
  /** How many moves of keys the log had when the sheets were last tidied. */
  readonly moves: number;
  /** The point of this log up to which the mailbox has every tile, so that only what came since is compared. */
  readonly left: string | null;
  /** The name there of one of the last of those tiles. While the mailbox has it, it is taken to have the others. */
  readonly mark: string | null;
  /** How many calls ago the mailbox was compared whole. */
  readonly sinceWhole: number;
  /** The hand-overs of keys that were found there, for devices that each have a key of their own. */
  readonly rings?: readonly string[];
}

/** What passed between a log and a mailbox. */
export interface Synced {
  /** What came in. A sheet that these devices did not write is among what was refused. */
  readonly pulled: Pulled;
  /** Keys that came in. */
  readonly keys: number;
  /** Tiles that went out. */
  readonly sent: number;
  /**
   * `waits` when no other device has handed this one a key yet, or it does not know who belongs. `out` when it does not
   * belong any more. Neither leaves anything.
   */
  readonly standing: 'in' | 'waits' | 'out';
  /** What to give the next call. */
  readonly reached: Reached;
}

type Keys = ReadonlyMap<string, Uint8Array>;
/** Keys that open what they are named after, each with its record. */
export type Fitting = Map<string, { readonly record: string; readonly key: Uint8Array }>;
type Sheets = ReadonlyMap<string, Uint8Array>;

/** What a sync asks of its log. `SealedLog` answers. */
export interface Side {
  pull(
    source: TileSource,
    place: Place | undefined,
    options: PullOptions,
    between: () => Promise<void>,
  ): Promise<Pulled>;
  /** Those of these keys that open what they are named after, and the names of the others. */
  fitting(keys: Keys): Promise<{ readonly good: Fitting; readonly refused: readonly string[] }>;
  /** Puts these keys in the vault in one write, and names them. */
  putAway(keys: Fitting): Promise<readonly string[]>;
  /** Which of these names of keys no longer open anything, and which cannot be told yet. */
  gone(steps: readonly string[]): Promise<{ readonly gone: string[]; readonly unknown: string[] }>;
  /** Every step that `gone` may call gone. */
  closedSteps(): Promise<ReadonlySet<string>>;
  /** How many moves of keys count here. It only grows. */
  moves(): number;
  holdsAll(keys: Keys): Promise<boolean>;
  /** The tiles that came since a point, and the point now. `null` when the point is none of this log's. */
  cameSince(
    point: string,
  ): Promise<{ readonly tiles: string[]; readonly point: string | null } | null>;
  /** The last tile that came, and the point of the last write, which may have brought only keys. */
  newest(): Promise<{ readonly tile: string | null; readonly point: string | null }>;
  /** The tiles whose records a store that has these may lack. */
  unsent(there: (tile: string) => boolean): Promise<string[]>;
  countOf(tile: string): Promise<number>;
  bytesOf(tile: string): Promise<Uint8Array>;
  /** The keys held of the records in these tiles, and of those that moves in them name. */
  keysIn(tiles: readonly string[]): Promise<Keys>;
  /** Notes the names under which a mailbox has tiles that came from here, and what is on its sheets. */
  noteSent(names: readonly string[], sheets: Sheets): Promise<void>;
  onSheets(names: readonly string[]): Promise<(Uint8Array | null)[]>;
}

export const isTile = (name: string): boolean => /^[0-9a-f]{64}$/.test(name);
export const isSheet = (name: string): boolean =>
  name.startsWith(SHEET) && isTile(name.slice(SHEET.length));
const sorted = (names: Iterable<string>): string[] => [...names].sort();

const firstOf = (step: string): string => step.slice(0, FIRST * 2);
const stepsOn = (keys: Keys): Uint8Array =>
  hexToBytes(sorted(keys.keys()).filter(isTile).map(firstOf).join(''));

/** The step that names each key, and the key: 64 bytes for each, in the order of the names. */
export function writeSheet(keys: Keys): Uint8Array {
  const out = new Uint8Array(keys.size * PAIR);
  for (const [i, step] of sorted(keys.keys()).entries()) {
    out.set(hexToBytes(step), i * PAIR);
    out.set(keys.get(step) as Uint8Array, i * PAIR + 32);
  }
  return out;
}
export function readSheet(sheet: Uint8Array): Map<string, Uint8Array> | null {
  if (sheet.length % PAIR !== 0) return null;
  const out = new Map<string, Uint8Array>();
  for (let at = 0; at < sheet.length; at += PAIR)
    out.set(bytesToHex(sheet.subarray(at, at + 32)), sheet.slice(at + 32, at + PAIR));
  return out;
}

/** What one key of a mailbox seals. */
interface Covers {
  readonly tiles: Cover;
  readonly sheets: Cover;
}
const coversOf = (key: Uint8Array): Covers => ({
  tiles: coverOf(key, ['names', 'nonces', 'tiles']),
  sheets: coverOf(key, ['sheet-names', 'sheet-nonces', 'sheets']),
});

/** A person's mailbox: a keeper, and the key that the person's devices share or this device's own. */
export class Mailbox {
  private readonly ring: Ring | null;
  /** By key, in hex. */
  private readonly covers = new Map<string, Covers>();
  /** What to seal with. A device that was handed no key has none. */
  private own: Covers | null = null;

  constructor(
    private readonly keeper: Keeper,
    key: Uint8Array | Device,
  ) {
    this.ring = key instanceof Uint8Array ? null : new Ring(key);
    if (key instanceof Uint8Array) this.own = this.coversFor(bytesToHex(key));
  }

  /**
   * Takes a store that nobody uses, and says whether it is this person's now. Two people in one store would each
   * find the other's tiles refused, and its keeper would see that they belong together. A device with a key of its own
   * finds it taken until another has handed it a key.
   */
  async claim(): Promise<boolean> {
    if (this.ring) {
      const names = await this.keeper.list();
      await this.open(names);
      if (names.length === 0) await this.settle([]);
      return this.covers.size > 0;
    }
    const { sheets } = this.own as Covers;
    // Asked first: not every store leaves alone what is there.
    if (!(await this.keeper.get(OWNER)))
      await this.keeper.put(OWNER, sheets.seal(OWNER, new Uint8Array()));
    const held = await this.keeper.get(OWNER);
    if (!held) throw new Error('it did not keep what it was given');
    return sheets.open(OWNER, held) !== null;
  }

  private coversFor(key: string): Covers {
    const held = this.covers.get(key) ?? coversOf(hexToBytes(key));
    this.covers.set(key, held);
    return held;
  }
  /** Reads the hand-overs among these names, and gives those that are there. */
  private async open(names: Iterable<string>): Promise<string[]> {
    const { ring } = this;
    if (!ring) return [];
    const there: string[] = [];
    for (const name of new Set(names)) {
      if (!isHandOver(name)) continue;
      const bytes = ring.has(name) ? null : await this.keeper.get(name);
      if (bytes) ring.learn(name, bytes);
      if (ring.has(name)) there.push(name);
    }
    for (const key of ring.keys()) this.coversFor(key);
    return there;
  }
  /** Settles what to seal with from now on, and hands it to the devices that lack it. */
  private async settle(rings: string[]): Promise<Synced['standing']> {
    const { ring } = this;
    if (!ring) return 'in';
    this.own = null;
    const members = ring.standing();
    if (typeof members === 'string') return members;
    const { key, handOver } = ring.toUse(members);
    if (handOver) {
      await this.keeper.put(handOver.name, handOver.bytes);
      ring.learn(handOver.name, handOver.bytes);
      rings.push(handOver.name);
    }
    this.own = this.coversFor(key);
    return 'in';
  }

  /** The names that a tile may be kept under, the one that it gets now first. */
  private namesOf(tile: string): string[] {
    const all = [...this.covers.values()].filter((x) => x !== this.own);
    return [...(this.own ? [this.own] : []), ...all].map((x) => x.tiles.nameOf(tile));
  }
  private nameOf(tile: string): string {
    return this.namesOf(tile)[0] ?? '';
  }
  private opened(of: keyof Covers, name: string, sealed: Uint8Array): Uint8Array | null {
    for (const x of this.covers.values()) {
      const bytes = x[of].open(name, sealed);
      if (bytes) return bytes;
    }
    return null;
  }

  /** @internal Brings `side` and this mailbox level. `SealedLog.sync` calls it. */
  async level(side: Side, before: Reached | undefined, options: PullOptions): Promise<Synced> {
    const { keeper } = this;
    let rings: string[] = [];
    let tail: Tail = { names: [], upTo: null, whole: false };
    const source: TileSource = {
      nameOf: (tile) => this.nameOf(tile),
      mayName: (tile, name) => this.namesOf(tile).includes(name),
      list: async () => (await keeper.list()).filter(isTile),
      // What these devices did not write is given as no tile, so it is refused alone and the rest still come.
      get: async (name) => {
        const sealed = await keeper.get(name);
        return sealed && (this.opened('tiles', name, sealed) ?? new Uint8Array());
      },
      since: async (after) => {
        tail = keeper.since
          ? await keeper.since(after)
          : { names: await keeper.list(), upTo: null, whole: true };
        // Read before the tiles, since a key is handed over before anything is sealed with it.
        rings = await this.open([...(before?.rings ?? []), ...tail.names]);
        if (this.covers.size === 0 && tail.names.some((name) => isTile(name) || isSheet(name)))
          tail = { names: [], upTo: after, whole: false };
        return { ...tail, names: tail.names.filter(isTile) };
      },
    };

    const read = new SheetsRead(this, side);
    // Without a point, a listing names those that are known again.
    const old = new Set([...(before?.known ?? []), ...(before?.sheets ?? [])]);
    let toRead: string[] | null = null;
    const sheetsToRead = (): string[] =>
      (toRead ??= [
        ...(before?.sheets ?? []),
        ...tail.names.filter((name) => isSheet(name) && !old.has(name)),
      ]);
    // Each once: a sheet may be looked at again.
    const keys = new Set<string>();
    const putAway = async (): Promise<void> => {
      for (const step of await side.putAway(read.taken())) keys.add(step);
    };
    const pulled = await side.pull(source, before?.place, options, async () => {
      const left = sheetsToRead();
      // Up to the first that names a record which has not come.
      for (let name = left.at(-1); name !== undefined; name = left.at(-1)) {
        if (!(await read.take(name))) break;
        left.pop();
      }
      await putAway();
    });
    const again: string[] = this.ring ? read.unopened : [];
    for (const name of sheetsToRead()) if (!(await read.take(name))) again.push(name);
    await putAway();
    await side.noteSent([], read.on);
    const known = pulled.place.of === null ? tail.names.filter(isSheet) : [];
    const standing = await this.settle(rings);
    const found = this.ring && { rings: rings.sort() };
    const taken = {
      pulled: { ...pulled, refused: [...pulled.refused, ...read.strange] },
      keys: keys.size,
    };
    if (standing !== 'in')
      return {
        ...taken,
        sent: 0,
        standing,
        reached: {
          place: pulled.place,
          sheets: again,
          known,
          moves: before?.moves ?? 0,
          left: before?.left ?? null,
          mark: before?.mark ?? null,
          sinceWhole: before?.sinceWhole ?? 0,
          ...found,
        },
      };

    // A mailbox that was lost, or put back as it was before the last tile, is given all it lacks, and may have keys again
    // that were taken out of it.
    const { whole } = tail;
    const there = new Set(tail.names.filter(isTile));
    const stands =
      !whole &&
      before?.left != null &&
      before.mark !== null &&
      before.sinceWhole + 1 < COMPARED_EACH &&
      (await this.has(before.mark));
    const moves = side.moves();
    const put: string[] = [];
    if (read.untidy || moves !== (before?.moves ?? 0) || !(whole || stands))
      // What this device put there itself is not read again, unless a key in it was never taken.
      again.push(...(await this.tidy(side, put)));

    const came = stands ? await side.cameSince(before.left) : null;
    let sending: string[];
    let left: string | null;
    let mark: string | null;
    if (came) {
      sending = came.tiles.filter((id) => !this.namesOf(id).some((name) => there.has(name)));
      left = came.point;
      mark = before?.mark ?? null;
    } else {
      // Read first. What is written meanwhile is then compared by the next call.
      const newest = await side.newest();
      const held = whole ? there : new Set((await keeper.list()).filter(isTile));
      sending = await side.unsent((id) => this.namesOf(id).some((name) => held.has(name)));
      left = newest.point;
      const names = newest.tile === null ? [] : this.namesOf(newest.tile);
      mark = names.find((name) => held.has(name)) ?? names[0] ?? null;
    }
    await this.leave(side, sending, put);
    const last = sending.at(-1);
    const unread = new Set(again);
    return {
      ...taken,
      sent: sending.length,
      standing,
      reached: {
        place: pulled.place,
        sheets: again,
        known: [...known, ...put.filter((name) => !unread.has(name))],
        moves,
        left,
        mark: last === undefined ? mark : this.nameOf(last),
        sinceWhole: came ? (before?.sinceWhole ?? 0) + 1 : 0,
        ...found,
      },
    };
  }

  /** The keys of a sheet, `null` for one that is gone, and `'strange'` for one that these devices did not write. */
  async sheet(name: string): Promise<Map<string, Uint8Array> | 'strange' | null> {
    const sealed = await this.keeper.get(name);
    if (!sealed) return null;
    const sheet = this.opened('sheets', name, sealed);
    return (sheet && readSheet(sheet)) ?? 'strange';
  }

  private async putSheet(keys: Keys, put: string[]): Promise<string> {
    const { sheets } = this.own as Covers;
    const sheet = writeSheet(keys);
    const name = `${SHEET}${sheets.nameOf(sha256Hex(sheet))}`;
    await this.keeper.put(name, sheets.seal(name, sheet));
    put.push(name);
    return name;
  }

  private async has(name: string): Promise<boolean> {
    return this.keeper.has ? this.keeper.has(name) : (await this.keeper.get(name)) !== null;
  }

  /**
   * Takes every key that was redacted or has moved on out of the sheets. Gives the sheets that it put there with
   * a key that is not held here: its record has not come, or the sheet came after this device had read the others.
   */
  private async tidy(side: Side, put: string[]): Promise<string[]> {
    const again: string[] = [];
    const closed = await side.closedSteps();
    const firsts = new Set([...closed].map(firstOf));
    const names = sorted((await this.keeper.list()).filter(isSheet));
    const on = new Map<string, Uint8Array>();
    for (const [i, noted] of (await side.onSheets(names)).entries()) {
      const name = names[i] as string;
      // A sheet never changes under its name, so one that has nothing closed on it need not be read.
      if (noted && !(bytesToHex(noted).match(/.{16}/g) ?? []).some((first) => firsts.has(first)))
        continue;
      const keys = await this.sheet(name);
      if (keys === null || keys === 'strange') continue;
      on.set(name, stepsOn(keys));
      const { gone } = await side.gone([...keys.keys()].filter((step) => closed.has(step)));
      if (gone.length === 0) continue;
      for (const step of gone) keys.delete(step);
      // The smaller one first: stopped between the two, no key is lost, and the next call goes on.
      if (keys.size > 0) {
        const smaller = await this.putSheet(keys, put);
        on.set(smaller, stepsOn(keys));
        if (!(await side.holdsAll(keys))) again.push(smaller);
      }
      await this.keeper.remove(name);
    }
    await side.noteSent([], on);
    return again;
  }

  /** Leaves these tiles, each after the keys of its records, so that whoever finds the one finds the other. */
  private async leave(side: Side, tiles: readonly string[], put: string[]): Promise<void> {
    for (let from = 0; from < tiles.length;) {
      let to = from;
      for (let records = 0; to < tiles.length; to++) {
        records += await side.countOf(tiles[to] as string);
        if (records > ON_A_SHEET && to > from) break;
      }
      const now = tiles.slice(from, to);
      from = to;
      const keys = await side.keysIn(now);
      const steps = sorted(keys.keys());
      const on = new Map<string, Uint8Array>();
      for (let i = 0; i < steps.length; i += ON_A_SHEET) {
        const some = new Map(
          steps.slice(i, i + ON_A_SHEET).map((step) => [step, keys.get(step) as Uint8Array]),
        );
        on.set(await this.putSheet(some, put), stepsOn(some));
      }
      // One at a time, so that a sync that is cut short leaves the same as the crate's would.
      const own = (this.own as Covers).tiles;
      const names = now.map(own.nameOf);
      for (const [i, id] of now.entries()) {
        const name = names[i] as string;
        await this.keeper.put(name, own.seal(name, await side.bytesOf(id)));
      }
      await side.noteSent(names, on);
    }
  }
}

/** What the sheets of a mailbox gave. */
class SheetsRead {
  /** What is on those that were read, to be noted here. */
  readonly on = new Map<string, Uint8Array>();
  /** Those that these devices did not write, and why they are refused. */
  readonly strange: { readonly name: string; readonly why: string }[] = [];
  /** Their names, to be read again by a device that may yet be handed the key. */
  readonly unopened: string[] = [];
  /** Whether one holds a key that has gone. */
  untidy = false;
  private good: Fitting = new Map();
  /** The last one, when it was read before its records came. */
  private early: { readonly name: string; readonly keys: Keys } | null = null;

  constructor(
    private readonly mailbox: Mailbox,
    private readonly side: Side,
  ) {}

  /** Those that are not in the vault yet. */
  taken(): Fitting {
    const { good } = this;
    this.good = new Map();
    return good;
  }

  /** Takes the keys of a sheet, and says whether that is all of them: not while a record that it names has not come. */
  async take(name: string): Promise<boolean> {
    const { early } = this;
    this.early = null;
    const keys = early?.name === name ? early.keys : await this.mailbox.sheet(name);
    // Another device has just put a smaller one in its place, which the next call finds.
    if (keys === null) return true;
    if (keys === 'strange') {
      this.strange.push({ name, why: 'it is not a sheet of these devices' });
      this.unopened.push(name);
      return true;
    }
    this.on.set(name, stepsOn(keys));
    const { good, refused } = await this.side.fitting(keys);
    for (const [step, x] of good) this.good.set(step, x);
    const { gone, unknown } = await this.side.gone(refused);
    this.untidy ||= gone.length > 0;
    if (unknown.length === 0) return true;
    this.early = { name, keys };
    return false;
  }
}

/** In memory, for tests. */
export function memoryKeeper(): Keeper {
  const held: [name: string, bytes: Uint8Array | null][] = [];
  const names = (from: number): string[] =>
    held.slice(from).flatMap(([name, bytes]) => (bytes ? [name] : []));
  const at = (name: string) => held.find(([other, bytes]) => other === name && bytes);
  return {
    list: async () => names(0),
    since: async (after) => {
      const n = after === null ? NaN : Number(after);
      const fits = Number.isInteger(n) && n >= 0 && n <= held.length;
      return { names: names(fits ? n : 0), upTo: String(held.length), whole: !fits };
    },
    get: async (name) => at(name)?.[1]?.slice() ?? null,
    has: async (name) => at(name) !== undefined,
    put: async (name, bytes) => {
      if (!at(name)) held.push([name, bytes.slice()]);
    },
    remove: async (name) => {
      const found = at(name);
      if (found) found[1] = null;
    },
  };
}
