/** The phone: SQLite for the rows, and the system's own protection for the key. */
import { dialWebSocket, type Host, type Row } from '@app/contract';
import { openOrCreate } from '@nativescript-community/sqlite';
// Gives the phone the WebSocket a browser has.
import '@valor/nativescript-websockets';

import { seedStore } from './seed.ts';

export function createNativeScriptHost(): Host {
  const db = openOrCreate('rows.db', { wal: true });
  const ready = (async () => {
    await db.execute('CREATE TABLE IF NOT EXISTS rows (id TEXT PRIMARY KEY, row TEXT NOT NULL)');
    await db.execute('CREATE TABLE IF NOT EXISTS notes (name TEXT PRIMARY KEY, text TEXT NOT NULL)');
  })();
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
    async readNote(name) {
      await ready;
      const [found] = await db.select('SELECT text FROM notes WHERE name = ?', [name]);
      return found ? String(found.text) : null;
    },
    async keepNote(name, text) {
      await ready;
      await db.execute('INSERT OR REPLACE INTO notes VALUES (?, ?)', [name, text]);
    },
    // A phone does not listen: it is seldom on a network where others can reach it, or awake to answer.
    dial: dialWebSocket,
  };
}
