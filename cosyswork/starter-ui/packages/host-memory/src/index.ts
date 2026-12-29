/** A device in memory, for tests and for looking at the screens in a browser. It forgets on reload. */
import type { Host, Row } from '@app/contract';

export interface MemoryHost extends Host {
  readonly rows: Map<string, Row>;
  /** Makes the next calls fail with this message, until it is null again. */
  fail: string | null;
}

export function createMemoryHost(seed: string | null = null, held: readonly Row[] = []): MemoryHost {
  const rows = new Map(held.map((row) => [row.id, row]));
  let kept = seed;
  const answer = async <T>(work: () => T): Promise<T> => {
    await Promise.resolve();
    if (host.fail !== null) throw new Error(host.fail);
    return work();
  };
  const host: MemoryHost = {
    name: 'memory',
    rows,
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
  };
  return host;
}
