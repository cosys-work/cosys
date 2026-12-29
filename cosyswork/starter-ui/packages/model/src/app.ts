/**
 * Your app: what people write down, what they can do, and what a screen shows. This one is a shared list.
 * It draws nothing and names no platform, so the computer and the phone run this same file.
 */
import type { Host, Row } from '@app/contract';
import { bytesToHex, generateSigningKey, hexToBytes, signingPublicKey } from '@cosys/crypto';
import { createMemo, createRoot, createSignal, flush } from 'solid-js';
import { z } from 'zod';

import { defineRows, type Author } from './rows.ts';

const Item = z.object({ title: z.string().trim().min(1).max(200), done: z.boolean() });
export const rows = defineRows('list', { 'list:item': Item });

export const FILTERS = ['all', 'open', 'done'] as const;
export type Filter = (typeof FILTERS)[number];

/** Everything a person can do, as plain data: a test, a saved trace or an agent can do the same. */
export type Intent =
  | { readonly type: 'add'; readonly title: string }
  | { readonly type: 'toggle'; readonly id: string }
  | { readonly type: 'remove'; readonly id: string }
  | { readonly type: 'filter'; readonly filter: Filter };

export interface ListItem {
  readonly id: string;
  readonly title: string;
  readonly done: boolean;
  /** The place it was first added at, which an edit does not change. */
  readonly added: string;
}

export function createApp(host: Host) {
  return createRoot((dispose) => {
    const [held, setHeld] = createSignal<readonly Row[]>([]);
    const [filter, setFilter] = createSignal<Filter>('all');
    const [ready, setReady] = createSignal(false);
    const [problem, setProblem] = createSignal<string | null>(null);

    const items = createMemo((): ListItem[] => {
      const replaced = new Map(held().map((row) => [row.id, row.supersedesId]));
      const first = (id: string): string => {
        const before = replaced.get(id);
        return before ? first(before) : id;
      };
      return rows
        .current(held(), 'list:item')
        .map(({ id, body }) => ({ id, ...body, added: first(id) }))
        .sort((a, b) => (a.added < b.added ? -1 : 1));
    });
    const shown = createMemo(() => items().filter(({ done }) => filter() === 'all' || done === (filter() === 'done')));
    const left = createMemo(() => items().filter(({ done }) => !done).length);

    let author: Author | undefined;
    /** What is on this device so far, kept apart from the signal, which changes a moment later. */
    let kept: readonly Row[] = [];

    async function keep(row: Row) {
      await host.addRows([row]);
      kept = [...kept, row];
      setHeld(kept);
    }
    async function start() {
      let seed = await host.readSeed();
      if (seed === null) {
        seed = bytesToHex(generateSigningKey());
        await host.keepSeed(seed);
      }
      const bytes = hexToBytes(seed);
      const found = await host.readRows();
      kept = found.filter(rows.isGenuine);
      setHeld(kept);
      author = { seed: bytes, key: bytesToHex(signingPublicKey(bytes)) };
      setReady(true);
      if (kept.length < found.length) setProblem(`${found.length - kept.length} rows on this device are damaged and are not shown.`);
    }
    async function run(intent: Intent) {
      if (intent.type === 'filter') return void setFilter(intent.filter);
      // It could not be opened before, for instance because the keychain was locked. It may be open now.
      if (!author) await start();
      if (!author) return;
      if (intent.type === 'add') {
        if (intent.title.trim() === '') return;
        return keep(rows.make(author, kept, 'list:item', { title: intent.title, done: false }));
      }
      const item = rows.current(kept, 'list:item').find(({ id }) => id === intent.id);
      if (!item) return; // it changed or went a moment before this
      if (intent.type === 'remove') return keep(rows.retract(author, kept, item.id));
      return keep(rows.make(author, kept, 'list:item', { ...item.body, done: !item.body.done }, { replaces: item.id }));
    }

    // One at a time, in order: each row names the one before it.
    const inTurn = async (work: () => Promise<void>, before: Promise<unknown>): Promise<boolean> => {
      await before;
      try {
        await work();
        return true;
      } catch (error) {
        setProblem(error instanceof Error ? error.message : String(error));
        return false;
      } finally {
        flush();
      }
    };
    let last = inTurn(start, Promise.resolve());

    return {
      /** False until this device's key and rows are read. */
      ready, items, shown, left, filter, problem,
      /**
       * Does one thing a person asked for. Resolves once every value here shows it, with false if it
       * could not be done, and then `problem` says why.
       */
      send(intent: Intent): Promise<boolean> {
        last = inTurn(() => {
          setProblem(null);
          return run(intent);
        }, last);
        return last;
      },
      /** Resolves once everything asked so far is done. */
      settled: (): Promise<unknown> => last,
      dispose,
    };
  });
}
export type App = ReturnType<typeof createApp>;
