/** The computer: SQLite and the system's keychain, through the four commands in `apps/desktop/src-tauri`. */
import type { Host, Row } from '@app/contract';
import { invoke, isTauri } from '@tauri-apps/api/core';

export { isTauri };

/** Tauri rejects with whatever the command returned, which here is a string. */
const call = <T>(command: string, args?: Record<string, unknown>): Promise<T> =>
  invoke<T>(command, args).catch((error: unknown) => {
    throw error instanceof Error ? error : new Error(String(error));
  });

export const createTauriHost = (): Host => ({
  name: 'tauri',
  readSeed: () => call<string | null>('read_seed'),
  keepSeed: (seed) => call<void>('keep_seed', { seed }),
  readRows: () => call<Row[]>('read_rows'),
  addRows: (rows) => call<void>('add_rows', { rows }),
});
