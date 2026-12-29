/**
 * Your app: what people write down, what they can do, and what a screen shows. This one is a shared list.
 * It draws nothing and names no platform, so the computer and the phone run this same file.
 */
import type { Host, Row } from '@app/contract';
import { createSync, defineRows, openDevice, retract, type Device, type Person, type Step, type Sync } from '@app/sync';
import { createMemo, createRoot, createSignal, flush } from 'solid-js';
import { z } from 'zod';

/** People here pass on each other's rows, so two of them need never meet to see the same list. */
const PASS_ON = true;

export const rows = defineRows('list', {
  'list:item': { travels: true, body: z.object({ title: z.string().trim().min(1).max(200) }) },
  // A row of its own, because only the author of a row can replace it, and anyone may tick an item off.
  'list:mark': { travels: true, body: z.object({ item: z.string(), done: z.boolean() }) },
});

export const FILTERS = ['all', 'open', 'done'] as const;
export type Filter = (typeof FILTERS)[number];

/** Everything a person can do, as plain data: a test, a saved trace or an agent can do the same. */
export type Intent =
  | { readonly type: 'add'; readonly title: string }
  | { readonly type: 'toggle'; readonly id: string }
  | { readonly type: 'remove'; readonly id: string }
  | { readonly type: 'filter'; readonly filter: Filter }
  /** Says who this is, and which relay to use if there is one. */
  | { readonly type: 'introduce'; readonly name: string; readonly relay: string }
  | { readonly type: 'invite' }
  | { readonly type: 'join'; readonly invite: string }
  /** Whether both screens show the same number. */
  | { readonly type: 'compared'; readonly same: boolean }
  | { readonly type: 'stop'; readonly person: string };

export interface ListItem {
  readonly id: string;
  readonly title: string;
  readonly done: boolean;
  /** Whether it was added here. Only the one who added an item can take it back. */
  readonly mine: boolean;
}
export interface AppOptions {
  /** Whether to sync by itself. A test says when instead. */
  readonly auto?: boolean;
}

/** The list as these rows tell it. Two devices with the same rows show the same list, whatever order they came in. */
function listOf(held: readonly Row[], me: string): ListItem[] {
  // Of all the marks on an item the latest counts, whoever made it. Rows are in order of their ids.
  const done = new Map(rows.current(held, 'list:mark').map(({ body }) => [body.item, body.done]));
  return rows.current(held, 'list:item').map(({ id, by, body }) => ({ id, title: body.title, done: done.get(id) ?? false, mine: by === me }));
}

export function createApp(host: Host, { auto = true }: AppOptions = {}) {
  return createRoot((dispose) => {
    const [held, setHeld] = createSignal<readonly Row[]>([]);
    const [key, setKey] = createSignal('');
    const [filter, setFilter] = createSignal<Filter>('all');
    const [ready, setReady] = createSignal(false);
    const [problem, setProblem] = createSignal<string | null>(null);
    const [name, setName] = createSignal('');
    const [relay, setRelay] = createSignal('');
    const [people, setPeople] = createSignal<readonly Person[]>([]);
    const [pairing, setPairing] = createSignal<Step>({ at: 'nothing' });

    const items = createMemo(() => listOf(held(), key()));
    const shown = createMemo(() => items().filter(({ done }) => filter() === 'all' || done === (filter() === 'done')));
    const left = createMemo(() => items().filter(({ done }) => !done).length);

    let device: Device | undefined;
    let sync: Sync | undefined;
    let over = false;
    /** Shows what the device holds now: after something was done here, and after something arrived. */
    function show() {
      if (!device || !sync || over) return;
      setHeld(device.rows());
      setName(sync.name());
      setRelay(sync.relay());
      if (JSON.stringify(sync.people()) !== JSON.stringify(people())) setPeople(sync.people());
      if (sync.step() !== pairing()) setPairing(sync.step());
      flush();
    }
    async function start() {
      device = await openDevice(host);
      sync = createSync(device, { passOn: PASS_ON, auto });
      if (over) return sync.dispose();
      sync.watch(show);
      setKey(device.key);
      await sync.start();
      setReady(true);
      show();
      if (device.damaged > 0) setProblem(`${device.damaged} rows on this device are damaged and are not shown.`);
    }
    async function run(intent: Intent): Promise<unknown> {
      if (intent.type === 'filter') return void setFilter(intent.filter);
      // It could not be opened before, for instance because the keychain was locked. It may be open now.
      if (!sync) await start();
      if (!device || !sync) return;
      const { author } = device;
      const item = 'id' in intent ? listOf(device.rows(), device.key).find(({ id }) => id === intent.id) : undefined;
      switch (intent.type) {
        case 'add':
          if (intent.title.trim() === '') return;
          return device.write((before) => rows.make(author, before, 'list:item', { title: intent.title }));
        case 'toggle':
          if (!item) return; // it went a moment before this
          return device.write((before) => rows.make(author, before, 'list:mark', { item: item.id, done: !item.done }));
        case 'remove':
          if (!item?.mine) return;
          return device.write((before) => retract(author, before, item.id));
        case 'introduce': return sync.introduce({ name: intent.name.trim(), relay: intent.relay.trim() || null });
        case 'invite': return sync.invite();
        case 'join': return sync.join(intent.invite);
        case 'compared': return sync.answer(intent.same);
        case 'stop': return sync.stopSharing(intent.person);
      }
    }

    // One at a time, in the order the person asked.
    const inTurn = async (work: () => Promise<unknown>, before: Promise<unknown>): Promise<boolean> => {
      await before;
      try {
        await work();
        return true;
      } catch (error) {
        setProblem(error instanceof z.ZodError ? 'That is not something the app can keep.' : error instanceof Error ? error.message : String(error));
        return false;
      } finally {
        show();
        flush();
      }
    };
    let last = inTurn(start, Promise.resolve());

    return {
      /** False until this device's key and rows are read. */
      ready, items, shown, left, filter, problem,
      /** This device's key, the name others see, and its relay. */
      key, name, relay,
      /** Who this device syncs with, and how far a pairing has come. */
      people, pairing,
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
      /** Reaches everyone once. The app does this by itself unless it was told not to. */
      sync: async (): Promise<void> => {
        await last;
        await sync?.sync();
        show();
      },
      /** Resolves once everything asked so far is done. */
      settled: (): Promise<unknown> => last,
      dispose(): void {
        over = true;
        sync?.dispose();
        dispose();
      },
    };
  });
}
export type App = ReturnType<typeof createApp>;
