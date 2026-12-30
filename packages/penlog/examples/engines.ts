/** The engines, each writing to disk before it says a write is done. */

import { createHash } from 'node:crypto';
import { join } from 'node:path';

import { DuckDBBlobValue, DuckDBInstance, type DuckDBValue } from '@duckdb/node-api';
import { RocksDatabase } from '@harperfast/rocksdb-js';
import Database from 'better-sqlite3';
import pg from 'pg';

import {
  encryptedEngine,
  engineSql,
  kvEngine,
  pgEngine,
  sqlEngine,
  type Engine,
  type PgRunner,
} from '@cosys/penlog';

export interface Opened {
  /** Runs a statement, on Postgres. */
  readonly run?: PgRunner;
  readonly engine: Engine;
  readonly close: () => Promise<void> | void;
}

export function sqlite(dir: string): Opened {
  const db = new Database(join(dir, 'pen.sqlite'));
  db.pragma('journal_mode = wal');
  db.pragma('synchronous = full');
  for (const s of engineSql('sqlite')) db.exec(s);
  const kept = new Map<string, Database.Statement>();
  const engine = sqlEngine({
    dialect: 'sqlite',
    run: async (text, params) => {
      const s = kept.get(text) ?? db.prepare(text);
      kept.set(text, s);
      if (s.reader) return s.all(...params) as Record<string, unknown>[];
      s.run(...params);
      return [];
    },
  });
  return { engine, close: () => void db.close() };
}

export async function duckdb(dir: string): Promise<Opened> {
  const instance = await DuckDBInstance.create(join(dir, 'pen.duckdb'));
  const db = await instance.connect();
  for (const s of engineSql('duckdb')) await db.run(s);
  const engine = sqlEngine({
    dialect: 'duckdb',
    run: async (text, params) => {
      const values = params.map((p): DuckDBValue =>
        typeof p === 'string' ? p : new DuckDBBlobValue(p),
      );
      const found = await (await db.run(text, values)).getRowObjects();
      return found.map((r) => ({
        ...r,
        ...(r['v'] instanceof DuckDBBlobValue ? { v: r['v'].bytes } : {}),
      }));
    },
  });
  return {
    engine,
    close: () => {
      db.closeSync();
      instance.closeSync();
    },
  };
}

export function rocksdb(dir: string): Opened {
  const db = RocksDatabase.open(join(dir, 'pen.rocks'), { encoding: 'binary' });
  const engine = kvEngine({
    getMany: async (keys) => db.getManyBinary(keys),
    async *entries({ gte, lt }) {
      for (const { key, value } of db.getRange({ start: gte, end: lt }))
        yield [key as string, value as Uint8Array] as const;
    },
    putAll: async (entries) => {
      await db.transaction(async (t) => {
        for (const [k, v] of entries)
          t.putSync(k, Buffer.from(v.buffer, v.byteOffset, v.byteLength));
      });
      await db.syncWal();
    },
  });
  return { engine, close: () => void db.close() };
}

/** A store of its own in the server that `PENLOG_PG` names, one for each folder. */
export async function postgres(dir: string): Promise<Opened> {
  const name = `pen_${createHash('sha256').update(dir).digest('hex').slice(0, 16)}`;
  const options = { connectionString: process.env['PENLOG_PG'] as string };
  const first = new pg.Client(options);
  await first.connect();
  await first.query(`create schema if not exists ${name}`);
  await first.query(`set search_path = ${name}`);
  for (const s of engineSql('postgres')) await first.query(s);
  await first.end();
  const pool = new pg.Pool({ ...options, max: 16, options: `-c search_path=${name},public` });
  const run: PgRunner = async (text, params) =>
    (await pool.query({ text, values: [...params] })).rows;
  return { engine: pgEngine({ run }), run, close: () => pool.end() };
}

/** The same, with only ciphertext below the log. Its key would come from the system's keystore. */
const encryptedAt =
  (open: Open): Open =>
  async (dir) => {
    const { engine: under, close } = await open(dir);
    return { engine: await encryptedEngine({ under, key: new Uint8Array(32).fill(7) }), close };
  };

type Open = (dir: string) => Opened | Promise<Opened>;
export const ENGINES: Readonly<Record<string, Open>> = {
  sqlite,
  duckdb,
  rocksdb,
  'rocksdb, encrypted': encryptedAt(rocksdb),
  ...(process.env['PENLOG_PG'] && { postgres, 'postgres, encrypted': encryptedAt(postgres) }),
};
