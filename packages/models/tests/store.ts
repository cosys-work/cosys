import type { ConnectionKind, Fetcher, ModelStore } from '../src/index.ts';

/** Two small folders in memory, and a list of every call that moved or removed something. */
export interface MemoryStore extends ModelStore {
  readonly placed: Map<string, Uint8Array>;
  readonly staging: Map<string, Uint8Array>;
}

export function memoryStore(): MemoryStore {
  const placed = new Map<string, Uint8Array>();
  const staging = new Map<string, Uint8Array>();
  const at = (id: string, name: string) => `${id}/${name}`;
  return {
    placed,
    staging,
    listModels: async () => [...new Set([...placed.keys()].map((key) => key.split('/')[0]!))],
    sizeOf: async (id, name) => placed.get(at(id, name))?.length ?? 0,
    stagingUriFor: (id, name) => at(id, name),
    stagingPathFor: (id, name) => `/staging/${at(id, name)}`,
    stagedSize: async (id, name) => staging.get(at(id, name))?.length ?? 0,
    async *readStaged(id, name) {
      for (const byte of staging.get(at(id, name)) ?? []) yield Uint8Array.of(byte);
    },
    async commit(id, name) {
      const bytes = staging.get(at(id, name))!;
      placed.set(at(id, name), bytes);
      staging.delete(at(id, name));
      return bytes.length;
    },
    discardStaged: async (id, name) => void staging.delete(at(id, name)),
    async removeModel(id) {
      for (const files of [placed, staging]) for (const key of [...files.keys()]) if (key.startsWith(`${id}/`)) files.delete(key);
    },
  };
}

/** Serves what it is given by address, two bytes at a time, and remembers what was asked for. */
export function memoryFetcher(store: MemoryStore, served: Record<string, Uint8Array>, dropAfter = Infinity): Fetcher & { readonly asked: { url: string; from: number }[] } {
  const asked: { url: string; from: number }[] = [];
  return {
    asked,
    async download({ url, destinationUri, resumeFrom = 0, onProgress, signal }) {
      asked.push({ url, from: resumeFrom });
      const whole = served[url];
      if (whole === undefined) throw new Error(`nothing at ${url}`);
      for (let end = Math.min(resumeFrom + 2, whole.length); ; end = Math.min(end + 2, whole.length)) {
        if (signal?.aborted || end > dropAfter) throw new Error('dropped');
        const before = store.staging.get(destinationUri)?.slice(0, resumeFrom) ?? new Uint8Array();
        store.staging.set(destinationUri, Uint8Array.from([...before, ...whole.slice(resumeFrom, end)]));
        onProgress?.({ bytesWritten: end, totalBytes: whole.length });
        if (end === whole.length) return;
      }
    },
  };
}

export const probe = (kind: ConnectionKind) => ({ connection: async () => kind });
