/**
 * A log in a folder, opened in one line. It needs Node 22.13 or later, for the SQLite that comes with it, and no package.
 *
 * @module
 */

import { mkdirSync } from 'node:fs';
import { mkdir, open as openFile, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';

import { hmacSha256, KEY_BYTES } from '@cosys/crypto';
import { PenError } from '@cosys/meta';

import { encryptedEngine } from './kernel/disk.ts';
import { engineSql, sqlEngine, type SqlRunner } from './kernel/engine.ts';
import { kindsOf, type Kind } from './kernel/kinds.ts';
import type { Keeper } from './kernel/mailbox.ts';
import { PenLog } from './kernel/open.ts';
import type { SealedLog, SealedLogOptions } from './kernel/sealed.ts';
import { encryptedVault, sqlVault, vaultSql } from './kernel/vault.ts';

/**
 * What `openFolder` needs. Only `key` and `kinds` are required. Without a `signer` nothing can be written,
 * and without a `door` as well nothing is taken from others.
 */
export interface FolderOptions extends Partial<
  Pick<
    SealedLogOptions,
    'signer' | 'door' | 'interest' | 'member' | 'nativeCheck' | 'memory' | 'stolen'
  >
> {
  /** 32 bytes from the system's keystore. Without them nothing in the folder can be read again. */
  readonly key: Uint8Array;
  /** Every kind that this log takes. A record of another is kept closed. */
  readonly kinds: readonly Kind[];
}

/**
 * A folder to back a log up to, such as one on another disk: `log.backUp(new Backup(folderKeeper(path), key), Date.now())`.
 * Each thing is a file. One is only ever there whole, also when the power goes.
 */
export function folderKeeper(folder: string): Keeper {
  const at = (name: string): string => {
    if (!/^[0-9a-z-]+$/.test(name)) throw new PenError(`${name} is no name of a file here`);
    return join(folder, name);
  };
  const missing = (e: unknown): null => {
    if ((e as { readonly code?: unknown }).code === 'ENOENT') return null;
    throw e;
  };
  const settle = async (path: string): Promise<void> => {
    const file = await openFile(path, 'r');
    try {
      await file.sync();
    } finally {
      await file.close();
    }
  };
  const has = async (name: string): Promise<boolean> =>
    (await stat(at(name)).catch(missing)) !== null;
  return {
    list: async () =>
      ((await readdir(folder).catch(missing)) ?? []).filter((name) => /^[0-9a-z-]+$/.test(name)),
    get: async (name) => {
      const bytes = await readFile(at(name)).catch(missing);
      return bytes && new Uint8Array(bytes);
    },
    has,
    put: async (name, bytes) => {
      if (await has(name)) return;
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const half = `${at(name)}.half`;
      const file = await openFile(half, 'w', 0o600);
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(half, at(name));
      // The name is in the folder, which has to reach the disk as well. Windows opens no folder, and keeps the order itself.
      if (process.platform !== 'win32') await settle(folder);
    },
    remove: (name) => rm(at(name), { force: true }),
  };
}

/** A log that is open. Close it when the program is done with it. */
export type FolderLog = SealedLog & { readonly close: () => void };

/**
 * Opens the log in this folder, and makes both when they are not there. All of it is encrypted: the log in `pen.db`, and
 * the key of each record in `vault.db`, which has to be left out of backups that keep old versions. Without a `door`
 * it takes records of its own `signer` and nobody else's.
 */
export async function openFolder(folder: string, o: FolderOptions): Promise<FolderLog> {
  const { key, kinds, ...rest } = o;
  if (key.length !== KEY_BYTES) throw new PenError(`a folder's key has ${KEY_BYTES} bytes`);
  const keyFor = (use: string) =>
    hmacSha256(key, new TextEncoder().encode(`penlog-folder/1 ${use}`));
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const open: DatabaseSync[] = [];
  const close = (): void => {
    for (const db of open.splice(0)) db.close();
  };
  const file = (name: string, statements: readonly string[]): SqlRunner => {
    const db = new DatabaseSync(join(folder, name));
    open.push(db);
    // The write-ahead log is emptied into the file at 1 MB. SQLite waits for 4, which for a small log is most of its room.
    for (const statement of ['pragma busy_timeout = 5000', ...statements]) db.exec(statement);
    db.exec('pragma wal_autocheckpoint = 256');
    return runner(db);
  };
  try {
    const under = sqlEngine({
      dialect: 'sqlite',
      run: file('pen.db', [
        'pragma journal_mode = wal',
        'pragma synchronous = full',
        ...engineSql('sqlite'),
      ]),
    });
    const vault = sqlVault({ run: file('vault.db', vaultSql()) });
    const log = await PenLog.open({
      door: (r) => (r.author === o.signer?.author ? null : 'only its owner writes in this log'),
      ...rest,
      ...kindsOf(kinds),
      engine: await encryptedEngine({ under, key: keyFor('log') }),
      vault: encryptedVault({ under: vault, key: keyFor('vault') }),
    });
    return Object.assign(log, { close });
  } catch (e) {
    close();
    throw e;
  }
}

function runner(db: DatabaseSync): SqlRunner {
  const kept = new Map<string, StatementSync>();
  return async (text, params) => {
    const statement = kept.get(text) ?? db.prepare(text);
    kept.set(text, statement);
    // It gives no rows for a statement that has none.
    return statement.all(...params) as Record<string, unknown>[];
  };
}
