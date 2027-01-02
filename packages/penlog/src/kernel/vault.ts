/**
 * Where the keys of sealed records are kept: the one place in PenLog that forgets. It is a store of
 * its own, never a table of the log, because the log's file refuses a delete and its tiles travel.
 *
 * @module
 */

import {
  bytesToHex,
  hmacSha256,
  KEY_BYTES,
  NONCE_BYTES,
  randomNonce,
  seal,
  tryOpen,
} from '@cosys/crypto';
import { PenError } from '@cosys/meta';

import type { SqlRunner, SqlValue } from './engine.ts';

/**
 * Where the keys of sealed records are kept. A redaction is as good as its `destroy`, so an implementation
 * must not leave a key where it can be found again.
 */
export interface Vault {
  /** Keeps the keys. Returns once they would survive a power cut. A key already held is left. */
  put(keys: ReadonlyMap<string, Uint8Array>): Promise<void>;
  /** The keys held among these. */
  get(ids: readonly string[]): Promise<Map<string, Uint8Array>>;
  /**
   * Destroys these keys, and what earlier calls may have left of theirs when they were cut short.
   * Safe to repeat. Throws when a trace is known to remain.
   */
  destroy(ids: readonly string[]): Promise<void>;
  /**
   * What the log noted last under this name, so that it need not go through all that was ever redacted when it opens. It
   * belongs in the vault's own store: a vault that is put back as it was then says so, and the log destroys again what came
   * back. Without this and `setNote` opening takes longer, and nothing else changes.
   */
  note?(name: string): Promise<Uint8Array | null>;
  /** Notes this in place of what was noted before. A power cut may take it back, and never the keys destroyed before it. */
  setNote?(name: string, note: Uint8Array): Promise<void>;
}

/**
 * A vault in memory, for tests. When the program ends the keys are gone, and nobody can read those records
 * again unless their keys are held elsewhere.
 */
export function memoryVault(): Vault {
  const held = new Map<string, Uint8Array>();
  const notes = new Map<string, Uint8Array>();
  return {
    note: async (name) => notes.get(name)?.slice() ?? null,
    setNote: async (name, note) => void notes.set(name, note.slice()),
    put: async (keys) => {
      for (const [id, key] of keys) if (!held.has(id)) held.set(id, key.slice());
    },
    get: async (ids) =>
      new Map(
        ids.flatMap((id) => {
          const key = held.get(id);
          return key ? [[id, key.slice()] as const] : [];
        }),
      ),
    destroy: async (ids) => {
      for (const id of ids) {
        held.get(id)?.fill(0);
        held.delete(id);
      }
    },
  };
}

/** Run on every connection to the vault's file, not once: `secure_delete` belongs to the connection. */
export const vaultSql = (): string[] => [
  'pragma journal_mode = wal',
  'pragma synchronous = full',
  'pragma secure_delete = on',
  'create table if not exists vault (id text primary key not null, key blob not null) without rowid',
  'create table if not exists note (name text primary key not null, note blob not null) without rowid',
];

const BATCH = 400;
const bytesOf = (x: unknown): Uint8Array =>
  x instanceof Uint8Array ? x.slice() : new Uint8Array(x as ArrayBuffer);

/**
 * SQLite, in a file apart from the log and opened with SQLCipher. A destroyed key is overwritten in
 * the file and the write-ahead log is emptied. A disk or a backup may still hold old blocks, which is
 * why the file itself has to be encrypted and left out of backups that keep old versions.
 */
export function sqlVault(options: { readonly run: SqlRunner }): Vault {
  const { run } = options;
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = last.then(work, work);
    last = mine.catch(() => undefined);
    return mine;
  };
  const each = async (
    ids: readonly string[],
    text: (marks: string) => string,
  ): Promise<Readonly<Record<string, unknown>>[]> => {
    const out: Readonly<Record<string, unknown>>[] = [];
    for (let i = 0; i < ids.length; i += BATCH) {
      const some = ids.slice(i, i + BATCH);
      out.push(...(await run(text(some.map(() => '?').join(', ')), some)));
    }
    return out;
  };
  return {
    put: (keys) =>
      inTurn(async () => {
        const all = [...keys];
        if (all.length === 0) return;
        await run('begin immediate', []);
        try {
          for (let i = 0; i < all.length; i += BATCH) {
            const some = all.slice(i, i + BATCH);
            await run(
              `insert or ignore into vault (id, key) values ${some.map(() => '(?, ?)').join(', ')}`,
              some.flat() as SqlValue[],
            );
          }
          await run('commit', []);
        } catch (e) {
          await run('rollback', []).catch(() => undefined);
          throw e;
        }
      }),
    get: (ids) =>
      inTurn(async () => {
        const rows = await each(
          [...new Set(ids)],
          (marks) => `select id, key from vault where id in (${marks})`,
        );
        return new Map(rows.map((r) => [r['id'] as string, bytesOf(r['key'])]));
      }),
    // Named as the columns of a key are, so that a runner need know no others.
    note: (name) =>
      inTurn(async () => {
        const [r] = await run('select name as id, note as key from note where name = ?', [name]);
        return r ? bytesOf(r['key']) : null;
      }),
    setNote: (name, note) =>
      inTurn(
        async () =>
          void (await run('insert or replace into note (name, note) values (?, ?)', [name, note])),
      ),
    destroy: (ids) =>
      inTurn(async () => {
        await each([...new Set(ids)], (marks) => `delete from vault where id in (${marks})`);
        const [r] = await run('pragma wal_checkpoint(truncate)', []);
        if (r && Number(r['busy']) !== 0)
          throw new Error(
            'the keys are deleted, but another reader of the vault holds its old pages; settle again',
          );
      }),
  };
}

/**
 * Any vault, with its keys and their names encrypted under one key, for a store that cannot encrypt its own file. A key
 * that is destroyed is gone from it as from the vault below.
 */
export function encryptedVault(options: {
  readonly under: Vault;
  readonly key: Uint8Array;
}): Vault {
  const { under, key: storeKey } = options;
  if (storeKey.length !== KEY_BYTES) throw new PenError(`a vault's key has ${KEY_BYTES} bytes`);
  const encoder = new TextEncoder();
  const names = hmacSha256(storeKey, encoder.encode('penlog-vault/1 names'));
  const values = hmacSha256(storeKey, encoder.encode('penlog-vault/1 values'));
  const nameOf = (id: string): string => bytesToHex(hmacSha256(names, encoder.encode(id)));
  const closed = (id: string, bytes: Uint8Array): Uint8Array => {
    const nonce = randomNonce();
    const sealed = seal(values, nonce, bytes, encoder.encode(id));
    const out = new Uint8Array(nonce.length + sealed.length);
    out.set(nonce);
    out.set(sealed, nonce.length);
    return out;
  };
  const opened = (id: string, bytes: Uint8Array): Uint8Array | null =>
    tryOpen(
      values,
      bytes.subarray(0, NONCE_BYTES),
      bytes.subarray(NONCE_BYTES),
      encoder.encode(id),
    );
  const noteId = (name: string): string => `note ${name}`;
  return {
    ...(under.note &&
      under.setNote && {
        note: async (name: string) => {
          const bytes = await under.note?.(nameOf(noteId(name)));
          // One that was changed is as good as none.
          return bytes ? opened(noteId(name), bytes) : null;
        },
        setNote: async (name: string, note: Uint8Array) =>
          under.setNote?.(nameOf(noteId(name)), closed(noteId(name), note)),
      }),
    put: (keys) =>
      under.put(new Map([...keys].map(([id, key]) => [nameOf(id), closed(id, key)] as const))),
    get: async (ids) => {
      const byName = new Map(ids.map((id) => [nameOf(id), id]));
      const out = new Map<string, Uint8Array>();
      for (const [name, bytes] of await under.get([...byName.keys()])) {
        const id = byName.get(name) as string;
        const key = opened(id, bytes);
        if (!key) throw new PenError('the vault was written with another key, or was changed');
        out.set(id, key);
      }
      return out;
    },
    destroy: (ids) => under.destroy(ids.map(nameOf)),
  };
}
