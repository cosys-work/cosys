/**
 * The device's rows in SQLite, and its attachments as files beside it. Rows are only ever added; the
 * one exception is `removeRows`, for a person who asks for their rows back.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { AttachmentBody, PeerStore, SyncEntry } from '@cosys/peer';

export interface Peer {
  readonly key: string;
  readonly name: string;
  readonly host: string | null;
  readonly port: number | null;
  /** How far the peer was known to hold each device's rows, at the last live sync. */
  readonly have: Readonly<Record<string, string>>;
  /** What the last letter left for them covered, so the same one is not sent twice. */
  readonly mailed: string | null;
  readonly stopped: boolean;
}

export interface Latest {
  readonly own: string | null;
  readonly others: string | null;
  readonly travelled: string | null;
}
export interface Store extends PeerStore {
  /**
   * Adds one row of this device's own. `make` runs inside the transaction and gets the latest ids held,
   * and the latest of this device's rows that travel, which the new one names as its `prev`.
   */
  append(deviceId: string, make: (latest: Latest) => SyncEntry): SyncEntry;
  /** The authors with a row missing: one that a later row of theirs names, and this device lacks. */
  gaps(): string[];
  get(id: string): SyncEntry | null;
  /** The rows of one kind that no later row by the same author replaces or takes back. */
  current(kind: string): SyncEntry[];
  /** This device's grants and revocations. */
  sharing(deviceId: string): SyncEntry[];
  /** Calls back after rows are added through this store. Returns the way to stop. */
  watch(listener: () => void): () => void;
  /** A number that changes when another process writes to this store. */
  version(): number;
  peers(): Peer[];
  savePeer(peer: Pick<Peer, 'key'> & Partial<Peer>): void;
  close(): void;
}

type Raw = Record<string, unknown>;

export function openStore(folder: string): Store {
  const files = join(folder, 'attachments');
  mkdirSync(files, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(folder, 'rows.db'));
  // Another process on this device may hold the same store: `serve` while you write a report.
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS rows (
      id TEXT PRIMARY KEY, device_id TEXT NOT NULL, kind TEXT NOT NULL,
      supersedes_id TEXT, target_id TEXT, travels INTEGER NOT NULL, prev TEXT, row TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS rows_by_device ON rows (device_id, id);
    CREATE INDEX IF NOT EXISTS rows_by_kind ON rows (kind, id);
    CREATE INDEX IF NOT EXISTS rows_by_superseded ON rows (supersedes_id);
    CREATE INDEX IF NOT EXISTS rows_by_target ON rows (target_id);
    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY, entry_id TEXT NOT NULL, sha256 TEXT NOT NULL, meta TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS attachments_by_entry ON attachments (entry_id);
    CREATE TABLE IF NOT EXISTS peers (
      key TEXT PRIMARY KEY, name TEXT NOT NULL, host TEXT, port INTEGER,
      have TEXT NOT NULL, mailed TEXT, stopped INTEGER NOT NULL
    ) STRICT;
  `);
  const insert = db.prepare('INSERT OR IGNORE INTO rows VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const add = (row: SyncEntry): boolean => {
    const { prev } = JSON.parse(row.payload) as { prev?: string | null };
    const { id, deviceId, kind, supersedesId, targetId } = row;
    const travels = prev === undefined ? 0 : 1;
    return insert.run(id, deviceId, kind, supersedesId, targetId, travels, prev ?? null, JSON.stringify(row)).changes > 0;
  };
  const parse = (raw: unknown): SyncEntry => JSON.parse(String((raw as Raw).row));
  const everyRow = (): SyncEntry[] => db.prepare('SELECT row FROM rows').all().map(parse);
  const fileOf = (sha256: string): string => {
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('not a SHA-256');
    return join(files, sha256);
  };

  const listeners = new Set<() => void>();
  function transaction<T>(work: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  const peers = (): Peer[] =>
    db.prepare('SELECT * FROM peers ORDER BY name').all().map((raw) => {
      const { have, stopped, ...rest } = raw as Raw;
      return { ...rest, have: JSON.parse(String(have)), stopped: stopped === 1 } as Peer;
    });
  const changed = () => listeners.forEach((listener) => listener());

  return {
    append(deviceId, make) {
      const row = transaction(() => {
        const latest = (where: string) =>
          (db.prepare(`SELECT max(id) AS id FROM rows WHERE device_id ${where}`).get(deviceId) as Raw).id as string | null;
        const made = make({ own: latest('= ?'), others: latest('<> ?'), travelled: latest('= ? AND travels = 1') });
        if (made.deviceId !== deviceId) throw new Error('a device appends only its own rows');
        if (!add(made)) throw new Error(`row ${made.id} is already held`);
        return made;
      });
      changed();
      return row;
    },
    gaps: () =>
      db
        .prepare(
          `SELECT DISTINCT device_id AS id FROM rows r WHERE prev IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM rows p WHERE p.id = r.prev AND p.device_id = r.device_id) ORDER BY id`,
        )
        .all()
        .map((raw) => String((raw as Raw).id)),
    get(id) {
      const raw = db.prepare('SELECT row FROM rows WHERE id = ?').get(id);
      return raw ? parse(raw) : null;
    },
    current: (kind) =>
      db
        .prepare(
          `SELECT row FROM rows r WHERE kind = ?
             AND NOT EXISTS (SELECT 1 FROM rows n WHERE n.supersedes_id = r.id AND n.kind = r.kind AND n.device_id = r.device_id)
             AND NOT EXISTS (SELECT 1 FROM rows n WHERE n.target_id = r.id AND n.kind = 'cosy:retract' AND n.device_id = r.device_id)
           ORDER BY id`,
        )
        .all(kind)
        .map(parse),
    sharing: (deviceId) =>
      db
        .prepare(`SELECT row FROM rows WHERE kind IN ('grant', 'revoke') AND device_id = ? ORDER BY id`)
        .all(deviceId)
        .map(parse),
    watch(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    version: () => Number((db.prepare('PRAGMA data_version').get() as Raw).data_version),
    peers,
    savePeer(change) {
      transaction(() => {
        const old = peers().find((peer) => peer.key === change.key);
        const peer: Peer = {
          name: change.key.slice(0, 8), host: null, port: null, have: {}, mailed: null, stopped: false, ...old, ...change,
        };
        db.prepare('INSERT OR REPLACE INTO peers VALUES (?, ?, ?, ?, ?, ?, ?)').run(
          peer.key, peer.name, peer.host, peer.port, JSON.stringify(peer.have), peer.mailed, peer.stopped ? 1 : 0,
        );
      });
    },
    close: () => db.close(),

    async cursors() {
      return db
        .prepare('SELECT device_id AS deviceId, max(id) AS lastUlid FROM rows GROUP BY device_id')
        .all()
        .map((raw) => ({ deviceId: String((raw as Raw).deviceId), lastUlid: String((raw as Raw).lastUlid) }));
    },
    async rowsSince(deviceId, after, limit) {
      return db
        .prepare('SELECT row FROM rows WHERE device_id = ? AND id > ? ORDER BY id LIMIT ?')
        .all(deviceId, after ?? '', limit)
        .map(parse);
    },
    async applyRows(rows) {
      const newIds = transaction(() => rows.filter(add).map((row) => row.id));
      if (newIds.length > 0) changed();
      return { inserted: newIds.length, skipped: rows.length - newIds.length, newIds };
    },
    async countRows(predicate) {
      return everyRow().filter(predicate).length;
    },
    async removeRows(predicate) {
      const orphans = new Set<string>();
      const removed = transaction(() => {
        const doomed = everyRow().filter(predicate);
        let attachments = 0;
        for (const { id } of doomed) {
          for (const raw of db.prepare('SELECT sha256 FROM attachments WHERE entry_id = ?').all(id)) {
            orphans.add(String((raw as Raw).sha256));
            attachments += 1;
          }
          db.prepare('DELETE FROM attachments WHERE entry_id = ?').run(id);
          db.prepare('DELETE FROM rows WHERE id = ?').run(id);
        }
        return { rows: doomed.length, attachments };
      });
      let attachmentsLeft = 0;
      for (const sha256 of orphans) {
        if (db.prepare('SELECT 1 FROM attachments WHERE sha256 = ?').get(sha256)) continue;
        try {
          rmSync(fileOf(sha256), { force: true });
        } catch {
          attachmentsLeft += 1;
        }
      }
      if (removed.rows > 0) changed();
      return { ...removed, attachmentsLeft };
    },

    async attachmentsFor(entryIds) {
      const find = db.prepare('SELECT meta FROM attachments WHERE entry_id = ?');
      return entryIds.flatMap((id) => find.all(id).map((raw): AttachmentBody => JSON.parse(String((raw as Raw).meta))));
    },
    async hasAttachment(sha256) {
      return existsSync(fileOf(sha256));
    },
    async *readAttachment(sha256) {
      if (existsSync(fileOf(sha256))) yield* createReadStream(fileOf(sha256));
    },
    async putAttachment(meta, chunks) {
      if (db.prepare('SELECT 1 FROM attachments WHERE id = ?').get(meta.id)) return true;
      // Written beside its final name and moved there once the digest is right, so a file that
      // stopped half way is never taken for a whole one.
      const partial = join(files, `${randomUUID()}.partial`);
      const hash = createHash('sha256');
      let size = 0;
      try {
        const out = createWriteStream(partial, { mode: 0o600 });
        const failed = new Promise<never>((_, reject) => out.once('error', reject));
        failed.catch(() => {});
        for await (const chunk of chunks) {
          size += chunk.length;
          if (size > meta.byteSize) break;
          hash.update(chunk);
          const copy = Uint8Array.from(chunk);
          await Promise.race([failed, new Promise<void>((done) => out.write(copy, () => done()))]);
        }
        await Promise.race([failed, new Promise<void>((done) => out.end(() => done()))]);
        if (size !== meta.byteSize || hash.digest('hex') !== meta.sha256) return false;
        renameSync(partial, fileOf(meta.sha256));
        db.prepare('INSERT OR IGNORE INTO attachments VALUES (?, ?, ?, ?)').run(
          meta.id, meta.entryId, meta.sha256, JSON.stringify(meta),
        );
        return true;
      } finally {
        rmSync(partial, { force: true });
      }
    },
  };
}
