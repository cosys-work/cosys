/**
 * What a mailbox sees of a log is the same in both languages. `crates/cosys-penlog/tests/mailbox_steps.rs` tells what the runs are
 * and plays the same ones. To play others: `PENLOG_STEPS=<file>`, with one that it wrote.
 */
import { readFileSync } from 'node:fs';

import { fromBase64 } from '@cosys/crypto/base64';
import { sha256Hex } from '@cosys/crypto';
import { expect, it } from 'vitest';

import {
  Mailbox,
  memoryEngine,
  memoryKeeper,
  memoryRemote,
  memoryVault,
  PenLog,
  signerOf,
  type Keeper,
  type Reached,
} from '../../src/index.ts';
import { decodeTile } from '../../src/kernel/tile.ts';

interface Step {
  readonly who: number;
  readonly some: number;
  readonly stamp: number;
  readonly what: string;
  readonly tile?: string;
  readonly key?: string;
  readonly stops?: number;
  readonly seen?: unknown;
}

const hash = (x: Uint8Array | string): string =>
  sha256Hex(typeof x === 'string' ? new TextEncoder().encode(x) : x).slice(0, 16);
const short = (names: readonly string[]): string[] => names.map((name) => name.slice(0, 18));
const me = signerOf(new Uint8Array(32).fill(1));
const shared = new Uint8Array(32).fill(5);

/** Writes down what is done to it, and lets so many changes through before the network goes. */
function watched() {
  const now = {
    held: memoryKeeper(),
    left: Infinity,
    did: [] as string[],
    read: new Set<string>(),
  };
  const change = (what: string): void => {
    if (now.left === 0) throw new Error('no network');
    now.left--;
    now.did.push(what);
  };
  const keeper: Keeper = {
    list: async () => {
      now.read.add('all names');
      return now.held.list();
    },
    since: async (after) => (now.held.since as Required<Keeper>['since'])(after),
    has: async (name) => (now.held.has as Required<Keeper>['has'])(name),
    get: async (name) => {
      now.read.add(name.slice(0, 18));
      return now.held.get(name);
    },
    put: async (name, bytes) => {
      change(`put ${name.slice(0, 18)} ${hash(bytes)}`);
      await now.held.put(name, bytes);
    },
    remove: async (name) => {
      change(`remove ${name.slice(0, 18)}`);
      await now.held.remove(name);
    },
  };
  const all = async (): Promise<[string, Uint8Array][]> =>
    Promise.all(
      (await now.held.list()).map(async (name) => [name, (await now.held.get(name)) as Uint8Array]),
    );
  return { now, keeper, all };
}

const device = async () => ({
  log: await PenLog.open({
    engine: memoryEngine(),
    vault: memoryVault(),
    signer: me,
    door: () => null,
    content: (_concept, x) => x,
  }),
  reached: undefined as Reached | undefined,
});
type Device = Awaited<ReturnType<typeof device>>;
const readable = async ({ log }: Device): Promise<string[]> =>
  (await log.scan({ concepts: ['note@1'] }))
    .filter((r) => r.entity !== '')
    .map((r) => r.id)
    .sort();

async function play(steps: readonly Step[], check: (at: number, seen: unknown) => void) {
  const devices = [await device(), await device(), await device()];
  const { now, keeper, all } = watched();
  const copies: [string, Uint8Array][][] = [];
  for (const [at, step] of steps.entries()) {
    const d = devices[step.who] as Device;
    const { log } = d;
    const open = await readable(d);
    const one = open.length > 0 ? [open[step.some % open.length] as string] : [];
    if (step.what === 'save') {
      const bytes = fromBase64(step.tile as string);
      const tile = decodeTile(bytes);
      const from = memoryRemote();
      await from.put(tile.id, bytes);
      await log.pull(from);
      await log.accept(new Map([[tile.ids[0] as string, fromBase64(step.key as string)]]));
    } else if (step.what === 'redact') await log.redact(one, step);
    else if (step.what === 'move') await log.move(one, { stamp: step.stamp, to: me.author });
    else if (step.what === 'cut') await log.cut('note@1');
    else if (step.what === 'forget') d.reached = undefined;
    else if (step.what === 'junk') {
      // What none of these devices wrote.
      const name = hash(new Uint8Array([step.some])).repeat(4);
      for (const at of [name, `k-${name}`])
        await now.held.put(at, new TextEncoder().encode('junk'));
    } else if (step.what === 'copy') copies.push(await all());
    else if (step.what === 'put back') {
      now.held = memoryKeeper();
      for (const [name, bytes] of copies[step.some % copies.length] ?? [])
        await now.held.put(name, bytes);
    } else {
      now.left = step.stops ?? Infinity;
      now.did = [];
      now.read = new Set();
      let said: unknown = 'stopped';
      try {
        const done = await log.sync(new Mailbox(keeper, shared), d.reached);
        // As an app keeps it.
        d.reached = JSON.parse(JSON.stringify(done.reached)) as Reached;
        expect(d.reached).toEqual(done.reached);
        said = {
          taken: done.pulled.taken,
          refused: done.pulled.refused.length,
          keys: done.keys,
          sent: done.sent,
          again: short(done.reached.sheets),
          known: hash([...done.reached.known].sort().join(' ')),
          moves: done.reached.moves,
          sinceWhole: done.reached.sinceWhole,
        };
      } catch (e) {
        expect((e as Error).message).toBe('no network');
      }
      const holds = (await all()).map(([name, bytes]) => `${name} ${hash(bytes)}\n`).join('');
      check(at, {
        did: now.did,
        read: [...now.read].sort(),
        said,
        holds: hash(holds),
        reads: hash((await readable(d)).join(' ')),
      });
    }
  }
}

const file = process.env.PENLOG_STEPS;
const runs = JSON.parse(
  readFileSync(file ?? new URL('../../vectors/mailbox-steps.json', import.meta.url), 'utf8'),
) as Step[][];

it.each(runs.map((steps, run) => [run, steps] as const))(
  'a mailbox sees the same of both languages in run %i',
  async (_, steps) => {
    let seen = 0;
    await play(steps, (at, now) => {
      seen++;
      expect(now, `step ${at}`).toEqual(steps[at]?.seen);
    });
    expect(seen).toBe(steps.filter((x) => x.what === 'sync').length);
  },
  60_000,
);
