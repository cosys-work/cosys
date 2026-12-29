/** The phone: SQLite for the rows, and the system's own protection for the key. */
import type { Host, Row } from '@app/contract';
import { openOrCreate } from '@nativescript-community/sqlite';

import { seedStore } from './seed.ts';

export function createNativeScriptHost(): Host {
  const db = openOrCreate('rows.db', { wal: true });
  const ready = db.execute('CREATE TABLE IF NOT EXISTS rows (id TEXT PRIMARY KEY, row TEXT NOT NULL)');
  return {
    name: 'nativescript',
    readSeed: async () => seedStore.read(),
    async keepSeed(seed) {
      if (seedStore.read() !== null) throw new Error('This device already has a key.');
      if (!seedStore.keep(seed)) throw new Error('The key could not be kept.');
    },
    async readRows() {
      await ready;
      return (await db.select('SELECT row FROM rows ORDER BY id')).map(({ row }) => JSON.parse(row) as Row);
    },
    async addRows(rows) {
      await ready;
      await db.batch(rows.map((row) => ['INSERT OR IGNORE INTO rows VALUES (?, ?)', [row.id, JSON.stringify(row)]]));
    },
  };
}
