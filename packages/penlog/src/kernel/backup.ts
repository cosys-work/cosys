/**
 * Copies of a sealed log with its keys, in a store that is not trusted: a folder, a disk or a server. The
 * log's tiles never change, so each is kept once. The keys are on sheets like those of a mailbox. Each call of
 * `SealedLog.backUp` adds a **generation**, a list of the tiles and sheets that it stands for.
 *
 * A generation has no key that was destroyed or had moved on when it was made. Older ones may, and are taken away after
 * 31 days, so that is how long something that was erased can still be got back, by mistake or on purpose. A receipt for an
 * erasure says so (`receipts.ts`).
 *
 * The store sees how many tiles, sheets and generations there are, their sizes, and when each generation was made.
 *
 * `backup.rs` in the crate writes the same bytes, and `vectors/backup.json` holds both to it.
 *
 * @module
 */

import { sha256Hex } from '@cosys/crypto';
import { PenError } from '@cosys/meta';

import type { Pulled } from './log.ts';
import {
  isSheet,
  isTile,
  ON_A_SHEET,
  readSheet,
  SHEET,
  writeSheet,
  type Keeper,
  type Side,
} from './mailbox.ts';
import { coverOf, type Cover, type TileSource } from './remote.ts';

/** How many days a backup may keep what was erased, unless it is told otherwise. */
export const BACKUP_DAYS = 31;
const DAY = 24 * 60 * 60 * 1000;

/** What a generation stands for. */
interface Generation {
  /** When it was made, in milliseconds. */
  readonly at: number;
  /** The ids of its tiles, in the order they came. */
  readonly tiles: readonly string[];
  /** The names of its sheets of keys. */
  readonly sheets: readonly string[];
}

/** What a call of `SealedLog.backUp` did. */
export interface BackedUp {
  /** Tiles that were new to it. */
  readonly tiles: number;
  /** Keys that are in the new generation. */
  readonly keys: number;
  /** Keys that the last generation had and this one does not, since they were destroyed or moved on. */
  readonly dropped: number;
  /** Old generations that were taken away. */
  readonly ended: number;
}

/** What a generation gave to a log. */
export interface Restored {
  readonly at: number;
  readonly pulled: Pulled;
  /** Keys that came in. */
  readonly keys: number;
}

const nameAt = (at: number): string => `g-${at.toString(16).padStart(14, '0')}-`;
const timeOf = (name: string): number | null => {
  const found = /^g-([0-9a-f]{14})-[0-9a-f]{64}$/.exec(name);
  return found ? parseInt(found[1] as string, 16) : null;
};

/**
 * Where a log is backed up to, and the key that seals it. Keep that key where the devices are not: on paper, or with
 * somebody else. Whoever has it and the store can read everything.
 *
 * One program at a time may back up to a store.
 */
export class Backup {
  private readonly tiles: Cover;
  private readonly sheets: Cover;
  private readonly generations: Cover;
  /** How many days a generation stays once a newer one is there. */
  readonly days: number;

  constructor(
    private readonly keeper: Keeper,
    key: Uint8Array,
    options: { readonly days?: number } = {},
  ) {
    this.tiles = coverOf(key, ['backup-names', 'backup-nonces', 'backup-tiles']);
    this.sheets = coverOf(key, ['backup-sheet-names', 'backup-sheet-nonces', 'backup-sheets']);
    this.generations = coverOf(key, ['backup-at-names', 'backup-at-nonces', 'backup-ats']);
    this.days = options.days ?? BACKUP_DAYS;
    if (!Number.isInteger(this.days) || this.days < 0)
      throw new PenError('a backup is kept a whole number of days');
  }

  /** When each generation was made, the oldest first. */
  async list(): Promise<number[]> {
    return namesOf(await this.keeper.list()).map(([, at]) => at);
  }

  /**
   * Reads all of a generation, the newest when no time is given, and says what it holds. It throws when something is missing
   * or damaged. A backup that was never read is a hope: call this now and then.
   */
  async check(
    at?: number,
  ): Promise<{ readonly at: number; readonly tiles: number; readonly keys: number }> {
    const g = await this.generation(at);
    for (const id of g.tiles)
      if (!(await this.tile(this.tiles.nameOf(id))))
        throw new PenError(`the backup lacks tile ${id}`);
    let keys = 0;
    for (const name of g.sheets) {
      const sheet = await this.sheet(name);
      if (!sheet) throw new PenError(`the backup lacks ${name}`);
      keys += sheet.size;
    }
    return { at: g.at, tiles: g.tiles.length, keys };
  }

  /** @internal `SealedLog.backUp` calls it. */
  async save(side: Side, at: number): Promise<BackedUp> {
    const { keeper } = this;
    if (!Number.isSafeInteger(at) || at < 0)
      throw new PenError('a backup needs the time in milliseconds');
    const all = await keeper.list();
    const there = new Set(all);
    const before = namesOf(all);
    const last = await this.newestThatOpens(before);

    const held = (last?.tiles ?? []).filter((id) => there.has(this.tiles.nameOf(id)));
    const has = new Set(held);
    const added = await side.unsent((id) => has.has(id));
    for (const id of added) {
      const name = this.tiles.nameOf(id);
      if (!there.has(name)) await keeper.put(name, this.tiles.seal(name, await side.bytesOf(id)));
    }

    // A key goes only when the log knows that it was destroyed or moved on. A log that is new, or that lost its vault, holds
    // none, and would otherwise empty the backup that it is to be restored from.
    const closed = await side.closedSteps();
    const sheets: string[] = [];
    const kept = new Set<string>();
    const loose = new Map<string, Uint8Array>();
    let dropped = 0;
    for (const name of last?.sheets ?? []) {
      // One that is damaged opens nothing any more. What this log holds of it is written again.
      const keys = there.has(name) ? await this.sheet(name, false) : null;
      if (!keys) continue;
      const { gone } = await side.gone([...keys.keys()].filter((step) => closed.has(step)));
      dropped += gone.length;
      if (gone.length === 0 && keys.size === ON_A_SHEET) {
        sheets.push(name);
        for (const step of keys.keys()) kept.add(step);
        continue;
      }
      for (const step of gone) keys.delete(step);
      for (const [step, key] of keys) loose.set(step, key);
    }
    for (const [step, key] of await side.keysIn(await side.unsent(() => false)))
      if (!kept.has(step)) loose.set(step, key);
    const steps = [...loose.keys()].sort();
    for (let i = 0; i < steps.length; i += ON_A_SHEET) {
      const some = steps.slice(i, i + ON_A_SHEET);
      const sheet = writeSheet(new Map(some.map((step) => [step, loose.get(step) as Uint8Array])));
      const name = `${SHEET}${this.sheets.nameOf(sha256Hex(sheet))}`;
      if (!there.has(name)) await keeper.put(name, this.sheets.seal(name, sheet));
      sheets.push(name);
    }

    // Last, so that a backup that is cut short leaves the one before it whole.
    const g: Generation = { at, tiles: [...held, ...added], sheets: sheets.sort() };
    const text = JSON.stringify(g);
    const name = `${nameAt(at)}${this.generations.nameOf(text)}`;
    if (!there.has(name))
      await keeper.put(name, this.generations.seal(name, new TextEncoder().encode(text)));
    const ended = await this.end(at, name);
    return { tiles: added.length, keys: kept.size + steps.length, dropped, ended };
  }

  /** @internal `SealedLog.restore` calls it. */
  async restore(side: Side, at?: number): Promise<Restored> {
    const g = await this.generation(at);
    const names = g.tiles.map(this.tiles.nameOf);
    const source: TileSource = {
      nameOf: this.tiles.nameOf,
      list: async () => names,
      get: (name) => this.tile(name),
    };
    const pulled = await side.pull(source, undefined, {}, async () => undefined);
    let keys = 0;
    for (const name of g.sheets) {
      const sheet = await this.sheet(name);
      if (!sheet) throw new PenError(`the backup lacks ${name}`);
      keys += (await side.putAway((await side.fitting(sheet)).good)).length;
    }
    return { at: g.at, pulled, keys };
  }

  /** Takes away the generations that are too old, and what only they stood for. The one just made always stays. */
  private async end(now: number, made: string): Promise<number> {
    const { keeper } = this;
    const all = await keeper.list();
    const old = namesOf(all).filter(([name, at]) => name !== made && at < now - this.days * DAY);
    for (const [name] of old) await keeper.remove(name);
    const ended = new Set(old.map(([name]) => name));
    const used = new Set<string>();
    for (const [name] of namesOf(all)) {
      if (ended.has(name)) continue;
      const g = await this.read(name);
      // What one that does not open stands for is not known, so nothing more is taken away until it has ended.
      if (!g) return old.length;
      for (const id of g.tiles) used.add(this.tiles.nameOf(id));
      for (const sheet of g.sheets) used.add(sheet);
    }
    for (const name of all)
      if ((isTile(name) || isSheet(name)) && !used.has(name)) await keeper.remove(name);
    return old.length;
  }

  private async generation(at?: number): Promise<Generation> {
    const all = namesOf(await this.keeper.list()).filter(
      ([, made]) => at === undefined || made === at,
    );
    const name = all.at(-1)?.[0];
    if (name === undefined)
      throw new PenError(
        at === undefined ? 'there is no backup here' : `there is no backup of ${at}`,
      );
    const g = await this.read(name);
    if (!g) throw new PenError('this backup is damaged, or was made with another key');
    return g;
  }
  private async newestThatOpens(
    names: readonly (readonly [string, number])[],
  ): Promise<Generation | null> {
    for (const [name] of [...names].reverse()) {
      const g = await this.read(name);
      if (g) return g;
    }
    if (names.length > 0)
      throw new PenError('the backups here are damaged, or were made with another key');
    return null;
  }
  private async read(name: string): Promise<Generation | null> {
    const sealed = await this.keeper.get(name);
    const text = sealed && this.generations.open(name, sealed);
    return text ? (JSON.parse(new TextDecoder().decode(text)) as Generation) : null;
  }
  private async tile(name: string): Promise<Uint8Array | null> {
    const sealed = await this.keeper.get(name);
    const tile = sealed && this.tiles.open(name, sealed);
    if (sealed && !tile) throw new PenError(`${name} in the backup is damaged`);
    return tile;
  }
  private async sheet(name: string, strict = true): Promise<Map<string, Uint8Array> | null> {
    const sealed = await this.keeper.get(name);
    const sheet = sealed && this.sheets.open(name, sealed);
    if (sealed && !sheet && strict) throw new PenError(`${name} in the backup is damaged`);
    return sheet && readSheet(sheet);
  }
}

/** The names of generations, each with its time, the oldest first. */
const namesOf = (names: readonly string[]): (readonly [string, number])[] =>
  names
    .flatMap((name) => {
      const at = timeOf(name);
      return at === null ? [] : [[name, at] as const];
    })
    .sort(([a], [b]) => (a < b ? -1 : 1));
