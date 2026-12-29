/**
 * What the app needs from the machine it runs on. Everything else in the app is the same on a computer
 * and a phone. This package imports nothing, so any side can depend on it.
 */

/** A row as `@cosys/peer` carries it: written once, signed by its author, and never changed. */
export interface Row {
  readonly id: string;
  readonly kind: string;
  readonly occurredAt: string;
  readonly recordedAt: string;
  /** The author's public key, in hex. */
  readonly deviceId: string;
  readonly source: 'manual' | 'photo_assisted' | 'imported' | 'system';
  /** The row this one replaces. */
  readonly supersedesId: string | null;
  /** The row this one takes back. */
  readonly targetId: string | null;
  readonly payload: string;
}

export interface Host {
  readonly name: string;
  /** This device's secret key in hex, or null the first time. Keep it in the system's keychain. */
  readSeed(): Promise<string | null>;
  /** Keeps a new key. Fails if there is one already, because losing a key loses the person's identity. */
  keepSeed(seed: string): Promise<void>;
  /** Every row held, in the order of their ids. */
  readRows(): Promise<readonly Row[]>;
  /** Adds rows, all or none. One whose id is already held stays as it is. */
  addRows(rows: readonly Row[]): Promise<void>;
  /** Something this device remembers and tells nobody, such as how to reach the people it is paired with. */
  readNote(name: string): Promise<string | null>;
  keepNote(name: string, text: string): Promise<void>;
  /** Opens a WebSocket to an address that starts with ws:// or wss://. */
  dial(url: string): Promise<Wire>;
  /** Answers other devices, on a machine that can. Gives the addresses it is reached at on its network. */
  listen?(answer: (wire: Wire) => void): Promise<readonly string[]>;
}

/** One WebSocket. A message is text or bytes, and arrives whole and in order. */
export interface Wire {
  send(message: string | Uint8Array): Promise<void>;
  /** The next message, or null once the other side has gone. */
  next(): Promise<string | Uint8Array | null>;
  close(): void;
}

/** Turns messages that arrive when they like into a `next` that waits for them. */
export function inbox() {
  const waiting: (string | Uint8Array)[] = [];
  let wanted: ((message: string | Uint8Array | null) => void) | null = null;
  let over = false;
  return {
    put(message: string | Uint8Array): void {
      if (over) return;
      if (!wanted) return void waiting.push(message);
      wanted(message);
      wanted = null;
    },
    end(): void {
      over = true;
      wanted?.(null);
      wanted = null;
    },
    next: (): Promise<string | Uint8Array | null> =>
      waiting.length > 0 ? Promise.resolve(waiting.shift()!)
      : over ? Promise.resolve(null)
      : new Promise((resolve) => (wanted = resolve)),
  };
}

/** Dials with the WebSocket a browser has, and that a phone gets from a plugin. */
export function dialWebSocket(url: string): Promise<Wire> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const { put, end, next } = inbox();
    socket.binaryType = 'arraybuffer';
    socket.onmessage = ({ data }) => put(typeof data === 'string' ? data : new Uint8Array(data as ArrayBuffer));
    socket.onerror = () => reject(new Error(`no answer from ${url}`));
    socket.onclose = () => {
      reject(new Error(`no answer from ${url}`));
      end();
    };
    socket.onopen = () =>
      resolve({
        next,
        close: () => socket.close(),
        async send(message) {
          if (socket.readyState !== 1) throw new Error('the connection is closed');
          // A copy, because the phone's WebSocket sends all of the buffer that a part of one points into.
          socket.send(typeof message === 'string' ? message : Uint8Array.from(message));
        },
      });
  });
}
