/**
 * Where devices leave tiles for each other: CouchDB or any store that speaks S3. A tile is stored
 * under a name that follows from its content, so writing it twice is writing it once, two devices never
 * write different bytes to one name, and no list of what is current has to be agreed.
 *
 * The caller passes `fetch`, which carries the address's sign-in. This package holds no key or host.
 *
 * @module
 */

import { bytesToHex, hmacSha256, NONCE_BYTES, seal, tryOpen } from '@cosys/crypto';

import { withoutEndSlashes } from './address.ts';
import type { Takes } from './interest.ts';
import type { Keeper } from './mailbox.ts';
import { TileError } from './tile.ts';

/** What came to a source after a point in it. */
export interface Tail {
  /** In the order they came to the source, if it keeps one. A pull starts with the last. */
  readonly names: readonly string[];
  /** The point to ask from next time, or `null` when nothing has come yet. */
  readonly upTo: string | null;
  /** Whether these are all of the source's tiles: it was not asked from a point, or does not know the one given. */
  readonly whole: boolean;
  /** What the source itself takes from others. Absent when it does not say, as a mailbox cannot. */
  readonly takes?: Takes;
}

/** What a log pulls from: a store that devices share, or another device's log (`Log.served`). */
export interface TileSource {
  /** The name a tile is kept under. */
  nameOf(tile: string): string;
  /** Whether a tile may be under this name, for a source that has more than one for it. */
  mayName?(tile: string, name: string): boolean;
  list(): Promise<string[]>;
  /** The bytes under a name, or `null`. What they claim to be is checked by the log that takes them. */
  get(name: string): Promise<Uint8Array | null>;
  /**
   * The names that came after a point, so that a pull costs what is new and not what is there. A source
   * that keeps no such order, as S3 does not, leaves this out and is listed whole. One that can read its
   * tiles names only those the interest takes. A mailbox cannot, and names them all.
   */
  since?(after: string | null, interest?: Takes): Promise<Tail>;
}

/**
 * A place where devices leave tiles for each other, to push to and pull from. It has no verb that removes a
 * tile.
 */
export interface Remote extends TileSource {
  /** Keeps a tile's bytes. One already kept is left as it is. */
  put(tile: string, bytes: Uint8Array): Promise<void>;
}

/**
 * The part of the platform's `fetch` that a remote uses. Pass one that signs in, since no remote here holds a
 * password.
 */
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const NAME = /^[0-9a-f]{64}$/;
const same = (tile: string): string => tile;

const failed = async (what: string, r: Response): Promise<Error> =>
  new Error(`${what}: ${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`);

/** A remote in memory, for tests and for devices that run in one program. */
export function memoryRemote(): Remote {
  const held = new Map<string, Uint8Array>();
  return {
    nameOf: same,
    list: async () => [...held.keys()],
    get: async (name) => held.get(name) ?? null,
    since: async (after) => ({
      names: [...held.keys()].slice(Number(after ?? 0)),
      upTo: String(held.size),
      whole: after === null,
    }),
    put: async (tile, bytes) => {
      if (!held.has(tile)) held.set(tile, bytes);
    },
  };
}

const base64 = (bytes: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

/** A CouchDB database, by its URL. Each tile is a document with one attachment. */
export const couchRemote = (options: { readonly fetch: Fetch; readonly url: string }): Remote =>
  remoteOf(couchKeeper(options));

/** A keeper that is given tiles alone. */
function remoteOf(keeper: Keeper): Remote {
  const tiles = (names: readonly string[]): string[] => names.filter((name) => NAME.test(name));
  const { since } = keeper;
  return {
    nameOf: same,
    list: async () => tiles(await keeper.list()),
    get: (name) => keeper.get(name),
    put: (tile, bytes) => keeper.put(tile, bytes),
    ...(since && {
      since: async (after: string | null) => {
        const tail = await since(after);
        return { ...tail, names: tiles(tail.names) };
      },
    }),
  };
}

/** The same database as a mailbox, for `SealedLog.sync`. */
export function couchKeeper(options: { readonly fetch: Fetch; readonly url: string }): Keeper {
  const { fetch } = options;
  const url = withoutEndSlashes(options.url);
  return {
    list: async () => {
      const r = await fetch(`${url}/_all_docs`);
      if (!r.ok) throw await failed('CouchDB list', r);
      const { rows } = (await r.json()) as { rows: { id: string }[] };
      return rows.map((x) => x.id);
    },
    since: async (after) => {
      const from = async (point: string) =>
        fetch(`${url}/_changes?${new URLSearchParams({ since: point })}`);
      let r = await from(after ?? '0');
      // A point it cannot read, such as one of a database that was made anew since.
      const lost = after !== null && r.status >= 400 && r.status < 500;
      if (lost) {
        await r.arrayBuffer();
        r = await from('0');
      }
      if (!r.ok) throw await failed('CouchDB changes', r);
      const { results, last_seq } = (await r.json()) as {
        results: { id: string; deleted?: boolean }[];
        last_seq: string | number;
      };
      return {
        names: results.filter((x) => !x.deleted).map((x) => x.id),
        upTo: String(last_seq),
        whole: after === null || lost,
      };
    },
    get: async (name) => {
      const r = await fetch(`${url}/${name}/tile`);
      if (r.status === 404) return null;
      if (!r.ok) throw await failed('CouchDB get', r);
      return new Uint8Array(await r.arrayBuffer());
    },
    // The document names its bytes without giving them.
    has: async (name) => {
      const r = await fetch(`${url}/${name}`);
      if (r.status !== 404 && !r.ok) throw await failed('CouchDB get', r);
      await r.arrayBuffer();
      return r.ok;
    },
    put: async (tile, bytes) => {
      const r = await fetch(`${url}/${tile}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          _attachments: { tile: { content_type: 'application/octet-stream', data: base64(bytes) } },
        }),
      });
      // 409: a document of this name is there, and only these bytes have this name.
      if (!r.ok && r.status !== 409) throw await failed('CouchDB put', r);
      await r.arrayBuffer();
    },
    // The database drops the bytes when it next compacts, which it does by itself.
    remove: async (name) => {
      // Another device may remove it at the same time, and then its revision is another or none.
      for (let left = 3; ; left--) {
        const found = await fetch(`${url}/${name}`);
        if (found.status === 404) return void (await found.arrayBuffer());
        if (!found.ok) throw await failed('CouchDB remove', found);
        const { _rev: rev } = (await found.json()) as { _rev: string };
        const r = await fetch(`${url}/${name}?${new URLSearchParams({ rev })}`, {
          method: 'DELETE',
        });
        if (!r.ok && r.status !== 404 && (r.status !== 409 || left === 1))
          throw await failed('CouchDB remove', r);
        await r.arrayBuffer();
        if (r.status !== 409) return;
      }
    },
  };
}

const unescaped = (xml: string): string =>
  xml.replace(
    /&(amp|lt|gt|quot|apos);/g,
    (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e as 'amp'],
  );

/** A bucket on S3 or a store that speaks it. `url` is the bucket's, and `fetch` signs the request. */
export const s3Remote = (options: {
  readonly fetch: Fetch;
  readonly url: string;
  readonly prefix?: string;
}): Remote => remoteOf(s3Keeper({ prefix: 'tiles/', ...options }));

/**
 * The same bucket as a mailbox, for `SealedLog.sync`. A bucket that keeps old versions keeps removed key sheets too, still
 * sealed.
 */
export function s3Keeper(options: {
  readonly fetch: Fetch;
  readonly url: string;
  readonly prefix?: string;
}): Keeper {
  const { fetch, prefix = 'mailbox/' } = options;
  const url = withoutEndSlashes(options.url);
  return {
    list: async () => {
      const names: string[] = [];
      let next: string | null = null;
      do {
        const query = new URLSearchParams({ 'list-type': '2', prefix });
        if (next !== null) query.set('continuation-token', next);
        const r = await fetch(`${url}/?${query}`);
        if (!r.ok) throw await failed('S3 list', r);
        const xml = await r.text();
        for (const [, k] of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) {
          const name = unescaped(k as string);
          if (name.startsWith(prefix)) names.push(name.slice(prefix.length));
        }
        const more = /<NextContinuationToken>([^<]*)</.exec(xml)?.[1];
        next = more ? unescaped(more) : null;
      } while (next !== null);
      return names;
    },
    get: async (name) => {
      const r = await fetch(`${url}/${prefix}${name}`);
      if (r.status === 404) return null;
      if (!r.ok) throw await failed('S3 get', r);
      return new Uint8Array(await r.arrayBuffer());
    },
    put: async (tile, bytes) => {
      const r = await fetch(`${url}/${prefix}${tile}`, { method: 'PUT', body: bytes.slice() });
      if (!r.ok) throw await failed('S3 put', r);
      await r.arrayBuffer();
    },
    remove: async (name) => {
      const r = await fetch(`${url}/${prefix}${name}`, { method: 'DELETE' });
      if (!r.ok && r.status !== 404) throw await failed('S3 remove', r);
      await r.arrayBuffer();
    },
  };
}

const label = (key: Uint8Array, use: string): Uint8Array =>
  hmacSha256(key, new TextEncoder().encode(`penlog/1 ${use}`));

/** Seals bytes so that every device gives the same content the same name and the same bytes. */
export interface Cover {
  readonly nameOf: (content: string) => string;
  readonly seal: (name: string, bytes: Uint8Array) => Uint8Array;
  /** `null` for what was not sealed under this key and name. */
  readonly open: (name: string, sealed: Uint8Array) => Uint8Array | null;
}

/** The nonce follows from the name, and the name from the content, so no nonce is used for two contents. */
export function coverOf(key: Uint8Array, [a, b, c]: readonly [string, string, string]): Cover {
  const names = label(key, a);
  const nonces = label(key, b);
  const sealing = label(key, c);
  const text = new TextEncoder();
  const nonceOf = (name: string): Uint8Array =>
    hmacSha256(nonces, text.encode(name)).slice(0, NONCE_BYTES);
  return {
    nameOf: (content) => bytesToHex(hmacSha256(names, text.encode(content))),
    seal: (name, bytes) => seal(sealing, nonceOf(name), bytes, text.encode(name)),
    open: (name, sealed) => tryOpen(sealing, nonceOf(name), sealed, text.encode(name)),
  };
}

/**
 * A remote whose keeper reads neither the tiles nor their content names: it sees how many there are,
 * how large each is and when it came. The nonce follows from the tile's name under a key of its own,
 * so a tile seals to the same bytes on every device and no nonce is used for two contents.
 */
export function encrypted(remote: Remote, key: Uint8Array): Remote {
  const cover = coverOf(key, ['names', 'nonces', 'tiles']);
  return {
    nameOf: (tile) => remote.nameOf(cover.nameOf(tile)),
    list: () => remote.list(),
    ...(remote.since && {
      since: (after: string | null) => (remote.since as Required<Remote>['since'])(after),
    }),
    get: async (name) => {
      const sealed = await remote.get(name);
      if (!sealed) return null;
      const opened = cover.open(name, sealed);
      if (!opened) throw new TileError(`${name} does not open with this key`);
      return opened;
    },
    put: (tile, bytes) => {
      const name = cover.nameOf(tile);
      return remote.put(name, cover.seal(name, bytes));
    },
  };
}
