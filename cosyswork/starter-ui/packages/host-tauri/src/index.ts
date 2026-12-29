/** The computer: SQLite, the system's keychain and the network, through the commands in `apps/desktop/src-tauri`. */
import { inbox, type Host, type Row, type Wire } from '@app/contract';
import { Channel, invoke, isTauri } from '@tauri-apps/api/core';

export { isTauri };

/** Tauri rejects with whatever the command returned, which here is a string. */
const call = <T>(command: string, args?: Parameters<typeof invoke>[1], options?: Parameters<typeof invoke>[2]): Promise<T> =>
  invoke<T>(command, args, options).catch((error: unknown) => {
    throw error instanceof Error ? error : new Error(String(error));
  });

/** What Rust sends: bytes for a message in bytes, text for one in text, and null when the connection ends. */
type Heard = ArrayBuffer | string | null;

function wireOver(channel: Channel<Heard>, id: Promise<number>): Wire {
  const { put, end, next } = inbox();
  channel.onmessage = (message) => {
    if (message === null) end();
    else put(typeof message === 'string' ? message : new Uint8Array(message));
  };
  return {
    next,
    async send(message) {
      const headers = { wire: String(await id), kind: typeof message === 'string' ? 'text' : 'bytes' };
      await call('wire_send', typeof message === 'string' ? new TextEncoder().encode(message) : message, { headers });
    },
    close: () => void id.then((wire) => call('wire_close', { wire })).catch(() => {}),
  };
}

export const createTauriHost = (): Host => ({
  name: 'tauri',
  readSeed: () => call<string | null>('read_seed'),
  keepSeed: (seed) => call<void>('keep_seed', { seed }),
  readRows: () => call<Row[]>('read_rows'),
  addRows: (rows) => call<void>('add_rows', { rows }),
  readNote: (name) => call<string | null>('read_note', { name }),
  keepNote: (name, text) => call<void>('keep_note', { name, text }),
  // In Rust, because a page may not open plain ws:// addresses, and those are what a home network has.
  async dial(url) {
    const channel = new Channel<Heard>();
    const id = call<number>('wire_dial', { url, heard: channel });
    const wire = wireOver(channel, id);
    await id;
    return wire;
  },
  async listen(answer) {
    const arrived = new Channel<number>();
    arrived.onmessage = (id) => {
      const channel = new Channel<Heard>();
      answer(wireOver(channel, call<void>('wire_take', { wire: id, heard: channel }).then(() => id)));
    };
    return call<string[]>('wire_listen', { arrived });
  },
});
