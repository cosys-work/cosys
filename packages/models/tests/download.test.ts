import { sha256Hex } from '@cosys/crypto';
import { describe, expect, it } from 'vitest';

import {
  deviceGate,
  type DownloadEvent,
  downloadModel,
  type DownloadProgress,
  downloadRefusal,
  installedBytes,
  isInstalled,
  type Model,
  pruneUnlisted,
  type ServedFile,
  stagedBytes,
} from '../src/index.ts';
import { memoryFetcher, memoryStore, probe } from './store.ts';

const GIB = 1024 ** 3;
const A = Uint8Array.of(1, 2, 3, 4, 5);
const B = Uint8Array.of(6, 7);
const file = (name: string, bytes: Uint8Array): ServedFile => ({ role: 'model', name, url: `https://models.example.org/${name}`, bytes: bytes.length, sha256: sha256Hex(bytes) });
const MODEL: Model<ServedFile> = { id: 'small', label: 'Small', files: [file('a', A), file('b', B)] };
const SERVED = { 'https://models.example.org/a': A, 'https://models.example.org/b': B };
const CAPABLE = { totalRamBytes: 8 * GIB, freeStorageBytes: 64 * GIB };
const RULES = { hosts: ['models.example.org'], minRamBytes: 5 * GIB };

function setting(served: Record<string, Uint8Array> = SERVED, dropAfter?: number) {
  const store = memoryStore();
  const fetcher = memoryFetcher(store, served, dropAfter);
  return { store, fetcher, deps: { store, fetcher, probe: probe('wifi'), capacity: CAPABLE } };
}

describe('whether a download may start', () => {
  it('asks the device, the pins, the hosts and the connection', () => {
    const ask = (model = MODEL, capacity = CAPABLE, connection: Parameters<typeof downloadRefusal>[2] = 'wifi', allowMetered = false) => downloadRefusal(model, capacity, connection, { ...RULES, allowMetered });
    expect(ask()).toBeNull();
    expect(ask(MODEL, { ...CAPABLE, totalRamBytes: 4 * GIB })).toBe('device');
    expect(ask(MODEL, { ...CAPABLE, totalRamBytes: Number.NaN })).toBe('device');
    expect(ask(MODEL, { ...CAPABLE, freeStorageBytes: 13 })).toBe('storage');
    expect(ask({ ...MODEL, files: [] })).toBe('unpinned');
    expect(ask({ ...MODEL, files: [{ ...MODEL.files[0]!, sha256: '' }] })).toBe('unpinned');
    for (const url of ['https://other.example.org/a', 'http://models.example.org/a', 'https://models.example.org:8443/a', 'https://someone@models.example.org/a'])
      expect(ask({ ...MODEL, files: [{ ...MODEL.files[0]!, url }] }), url).toBe('unpinned');
    expect([ask(MODEL, CAPABLE, 'metered'), ask(MODEL, CAPABLE, 'metered', true)]).toEqual(['metered', null]);
    expect([ask(MODEL, CAPABLE, 'none', true), ask(MODEL, CAPABLE, 'unknown', true)]).toEqual(['offline', 'offline']);
  });

  it('wants room for the model twice over', () => {
    expect(deviceGate({ ...CAPABLE, freeStorageBytes: 14 }, 7, 0)).toEqual({ allowed: true });
    expect(deviceGate({ ...CAPABLE, freeStorageBytes: 13 }, 7, 0)).toEqual({ allowed: false, reason: 'storage' });
    expect(deviceGate({ ...CAPABLE, freeStorageBytes: -1 }, 7, 0)).toEqual({ allowed: false, reason: 'unknown' });
  });

  it('fetches nothing once it is refused', async () => {
    const { deps, fetcher } = setting();
    const events: DownloadEvent[] = [];
    expect(await downloadModel(MODEL, { ...deps, probe: probe('metered') }, { ...RULES, onEvent: (event) => events.push(event) })).toEqual({ ok: false, refusal: 'metered' });
    expect(fetcher.asked).toEqual([]);
    expect(events).toEqual([{ type: 'refused', modelId: 'small', refusal: 'metered' }]);
  });
});

describe('a download', () => {
  it('puts every file in place, and says how far the whole model has come', async () => {
    const { deps, store } = setting();
    const seen: DownloadProgress[] = [];
    const events: string[] = [];
    expect(await downloadModel(MODEL, deps, { ...RULES, onProgress: (p) => seen.push(p), onEvent: ({ type }) => events.push(type) })).toEqual({ ok: true, bytes: 7 });
    expect(await isInstalled(store, MODEL)).toBe(true);
    expect(store.staging.size).toBe(0);
    expect(seen.map((p) => `${p.fileIndex} ${p.bytesWritten}${p.phase === undefined ? '' : ' checking'}`)).toEqual(['1 2', '1 4', '1 5', '1 5 checking', '1 5', '2 7', '2 7 checking', '2 7']);
    expect(events).toEqual(['begin', 'verified', 'verified', 'done']);
  });

  it('throws away a file whose digest does not match', async () => {
    const { deps, store } = setting({ ...SERVED, 'https://models.example.org/a': Uint8Array.of(9, 9, 9, 9, 9) });
    expect(await downloadModel(MODEL, deps, RULES)).toEqual({ ok: false, failure: 'digest' });
    expect([store.placed.size, store.staging.size]).toEqual([0, 0]);
  });

  it('keeps what arrived when the connection drops, and carries on from it', async () => {
    const { deps, store } = setting(SERVED, 4);
    const failed: DownloadEvent[] = [];
    expect(await downloadModel(MODEL, deps, { ...RULES, onEvent: (event) => event.type === 'failed' && failed.push(event) })).toEqual({ ok: false, failure: 'transport' });
    expect(failed).toMatchObject([{ stage: 'transport', name: 'a', stagedBytes: 4 }]);
    expect([await stagedBytes(store, MODEL), await installedBytes(store, MODEL)]).toEqual([4, 0]);
    const again = memoryFetcher(store, SERVED);
    expect(await downloadModel(MODEL, { ...deps, fetcher: again }, RULES)).toEqual({ ok: true, bytes: 7 });
    expect(again.asked.map(({ from }) => from)).toEqual([4, 0]);
  });

  it('checks a file that carried on, starts again from one that is too long, and does not fetch one that is whole', async () => {
    for (const [staged, asked, outcome] of [
      [Uint8Array.of(9, 9), [2, 0], { ok: false, failure: 'digest' }],
      [Uint8Array.of(1, 2, 3, 4, 5, 6), [0, 0], { ok: true, bytes: 7 }],
      [A, [0], { ok: true, bytes: 7 }],
    ] as const) {
      const { deps, store, fetcher } = setting();
      store.staging.set('small/a', staged);
      expect(await downloadModel(MODEL, deps, RULES)).toEqual(outcome);
      expect(fetcher.asked.map(({ from }) => from)).toEqual(asked.slice(0, outcome.ok ? 2 : 1));
    }
  });

  it('does not fetch a file that is in place', async () => {
    const { deps, store, fetcher } = setting();
    store.placed.set('small/a', A);
    expect(await downloadModel(MODEL, deps, RULES)).toEqual({ ok: true, bytes: 7 });
    expect(fetcher.asked.map(({ url }) => url)).toEqual(['https://models.example.org/b']);
  });

  it('says it was stopped by the person, and keeps what arrived', async () => {
    const { deps, store } = setting();
    const stop = new AbortController();
    const outcome = await downloadModel(MODEL, deps, { ...RULES, signal: stop.signal, onProgress: () => stop.abort() });
    expect([outcome, await stagedBytes(store, MODEL)]).toEqual([{ ok: false, failure: 'cancelled' }, 2]);
  });

  it('keeps the file when it could not be read or moved, and says at which step', async () => {
    for (const [stage, broken] of [
      ['digest', { hashFile: async () => Promise.reject(new Error('no')) }],
      ['commit', {}],
    ] as const) {
      const { deps, store } = setting();
      if (stage === 'commit') store.commit = async () => Promise.reject(new Error('no'));
      const steps: string[] = [];
      expect(await downloadModel(MODEL, { ...deps, ...broken }, { ...RULES, onEvent: (event) => event.type === 'failed' && steps.push(event.stage) })).toEqual({ ok: false, failure: 'transport' });
      expect([steps, await stagedBytes(store, MODEL)]).toEqual([[stage], 5]);
    }
  });

  it('takes a digest from native code, over the path', async () => {
    const { deps, store } = setting();
    const paths: string[] = [];
    store.readStaged = () => {
      throw new Error('read in JavaScript');
    };
    const hashFile = async (path: string) => (paths.push(path), sha256Hex(path.endsWith('/a') ? A : B));
    expect(await downloadModel(MODEL, { ...deps, hashFile }, RULES)).toEqual({ ok: true, bytes: 7 });
    expect(paths).toEqual(['/staging/small/a', '/staging/small/b']);
  });
});

it('removes the models a list no longer has', async () => {
  const { store } = setting();
  store.placed.set('small/a', A);
  store.placed.set('older/a', A);
  expect(await pruneUnlisted(store, [MODEL])).toEqual(['older']);
  expect([...store.placed.keys()]).toEqual(['small/a']);
});
