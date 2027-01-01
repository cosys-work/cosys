/**
 * What a reader works out of a tile and wants again, such as a sketch of its vectors, so that a concept larger than
 * memory is searched without its tiles. Notes are made of one tile alone, which never changes, so they never go stale. The
 * log keeps them beside the tile, and a sealed one keeps them encrypted beside its opened copy, whose key they go with.
 *
 * @module
 */

import { PenError } from '@cosys/meta';

import { Cache } from './cache.ts';
import type { Engine } from './engine.ts';
import type { Closed } from './log.ts';
import type { Tile } from './tile.ts';

export interface NoteKind {
  /** Says all that the notes depend on beside the tile, since notes of one name are taken for the same. */
  readonly name: string;
  /** The first is read of every tile, and the others when they are asked for. Every program makes the same. */
  readonly make: (tile: Tile) => readonly Uint8Array[];
}

/** A tile that was not read, by its notes. */
export interface Noted {
  readonly id: string;
  /** The rows to read, and those whose content is closed, as a `Part` has them. */
  readonly rows: readonly number[];
  readonly closed?: Closed;
  readonly first: Uint8Array;
}

export interface Notes {
  readonly tiles: readonly Noted[];
  /** Other notes, by the tile and their number. `null` when content was closed meanwhile, so that all has to be asked again. */
  read(asked: readonly (readonly [tile: string, at: number])[]): Promise<Uint8Array[] | null>;
}

/** How the notes of a tile are kept: under which name, and closed how. */
export interface Lock {
  readonly name: string;
  close(plain: Uint8Array, about: string): Uint8Array;
  open(bytes: Uint8Array, about: string): Uint8Array | null;
}

/** Notes read from an engine at once. */
const AT_ONCE = 64;

/** Keeps notes in an engine, and the first ones at hand. */
export class Notebook {
  private readonly firsts: Cache<Uint8Array>;

  constructor(
    private readonly engine: Engine,
    memory: number,
  ) {
    this.firsts = new Cache(memory);
  }

  private nameOf(lock: Lock, kind: string, at: number): string {
    return `${lock.name}/${encodeURIComponent(kind)}/${at}`;
  }

  /** The first note of each, or `null` where there is none. */
  async first(locks: readonly Lock[], kind: string): Promise<(Uint8Array | null)[]> {
    const out = locks.map((lock) => this.firsts.get(this.nameOf(lock, kind, 0)) ?? null);
    const away = locks.flatMap((_, i) => (out[i] ? [] : [i]));
    for (let i = 0; i < away.length; i += AT_ONCE) {
      const some = away.slice(i, i + AT_ONCE);
      const found = await this.read(
        some.map((at) => [locks[at] as Lock, 0]),
        kind,
      );
      some.forEach((at, j) => {
        const note = found[j];
        if (!note) return;
        out[at] = note;
        this.firsts.set(this.nameOf(locks[at] as Lock, kind, 0), note, note.length);
      });
    }
    return out;
  }

  async read(
    asked: readonly (readonly [lock: Lock, at: number])[],
    kind: string,
  ): Promise<(Uint8Array | null)[]> {
    const names = asked.map(([lock, at]) => this.nameOf(lock, kind, at));
    const found = await this.engine.read(names);
    return found.map((bytes, i) => {
      const [lock] = asked[i] as (typeof asked)[number];
      return bytes && lock.open(bytes, names[i] as string);
    });
  }

  /** Writes all the notes of a tile, or none. */
  async write(lock: Lock, kind: string, notes: readonly Uint8Array[]): Promise<void> {
    const entries = notes.map((note, at) => {
      const name = this.nameOf(lock, kind, at);
      return [name, lock.close(note, name)] as const;
    });
    await this.engine.write(entries).catch(async (e: unknown) => {
      // Another program was first, and made the same.
      if (!(e instanceof PenError) || !(await this.engine.read([this.nameOf(lock, kind, 0)]))[0])
        throw e;
    });
  }

  forget(): void {
    this.firsts.drop(() => true);
  }
}

/** In the clear, as a plain log keeps its tiles. */
export const plainLock = (tile: string): Lock => ({
  name: `w/${tile}`,
  close: (plain) => plain,
  open: (bytes) => bytes,
});
