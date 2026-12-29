/** A device in memory, for tests and for looking at the screens in a browser. It forgets on reload. */
import { dialWebSocket, type Host, type Row } from '@app/contract';

export { createNetwork, type Network } from './network.ts';

export interface MemoryHost extends Host {
  readonly rows: Map<string, Row>;
  readonly notes: Map<string, string>;
  /** Makes the next calls fail with this message, until it is null again. */
  fail: string | null;
}
export interface MemoryOptions {
  readonly seed?: string;
  readonly rows?: Iterable<Row>;
  readonly notes?: Iterable<readonly [string, string]>;
  /** The network it is on. Without one it dials as a browser does, and nobody can dial it. */
  readonly on?: Pick<Host, 'dial' | 'listen'>;
}

export function createMemoryHost({ seed, rows: held = [], notes: noted = [], on = { dial: dialWebSocket } }: MemoryOptions = {}): MemoryHost {
  const rows = new Map([...held].map((row) => [row.id, row]));
  const notes = new Map(noted);
  let kept = seed ?? null;
  const answer = async <T>(work: () => T): Promise<T> => {
    await Promise.resolve();
    if (host.fail !== null) throw new Error(host.fail);
    return work();
  };
  const host: MemoryHost = {
    name: 'memory',
    rows,
    notes,
    fail: null,
    readSeed: () => answer(() => kept),
    keepSeed: (next) =>
      answer(() => {
        if (kept !== null) throw new Error('This device already has a key.');
        kept = next;
      }),
    readRows: () => answer(() => [...rows.values()].sort((a, b) => (a.id < b.id ? -1 : 1))),
    addRows: (added) =>
      answer(() => {
        for (const row of added) if (!rows.has(row.id)) rows.set(row.id, row);
      }),
    readNote: (name) => answer(() => notes.get(name) ?? null),
    keepNote: (name, text) => answer(() => void notes.set(name, text)),
    ...on,
  };
  return host;
}
