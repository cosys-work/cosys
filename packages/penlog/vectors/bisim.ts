/**
 * The bisimulation between `@cosys/penlog` and the `cosys-penlog` crate. Two devices, `a` and `b`, each hold a
 * sealed log, and share one remote. A third owner, `c`, is a key that neither device holds, so a record whose key
 * moves to `c` is closed on both. A run is a list of steps drawn from a seed; after each step, what each
 * device shows is put in a normal form. `bisim.json` holds the runs with what this package showed, and the
 * crate's `tests/bisim.rs` takes the same steps and must show the same, step by step. When a step or what is shown
 * changes, write the file again:
 *
 *     PENLOG_BISIM=write npx vitest run packages/penlog/tests/kernel/bisim.test.ts
 *
 * Each side makes its own random keys, so the same record has a different id on each. A record is named
 * instead by the step that wrote it (`3.1` is the second record of step 3), and a key move by what it moves and
 * the step it follows (`move 3.1 under 3.1`). Everything is compared by those names, and in their order.
 *
 * @module
 */

import { gen, mulberry32, type Rec } from '@cosys/meta';

import { memoryEngine } from '../src/kernel/engine.ts';
import type { Place } from '../src/kernel/log.ts';
import { memoryRemote, type Remote } from '../src/kernel/remote.ts';
import { KEY_MOVE, SealedLog, type Content } from '../src/kernel/sealed.ts';
import { signerOf } from '../src/kernel/signed.ts';
import { memoryVault } from '../src/kernel/vault.ts';

export type Device = 'a' | 'b';
export const DEVICES: readonly Device[] = ['a', 'b'];
/** Who a key can be moved to: either device, or `c`, whom neither device holds a key for. */
export type Owner = Device | 'c';
export const OWNERS: readonly Owner[] = ['a', 'b', 'c'];

/** Each owner's signing secret: 32 bytes of `0x0a` for `a`, of `0x0b` for `b` and of `0x0c` for `c`. */
export const secretOf = (owner: Owner): Uint8Array =>
  new Uint8Array(32).fill(owner === 'a' ? 0x0a : owner === 'b' ? 0x0b : 0x0c);

/** A draft as a step gives it: a ref names its target by the step that wrote it. */
export interface StepDraft {
  readonly concept: string;
  readonly stamp: number;
  readonly entity: string;
  readonly refs: readonly { readonly role: string; readonly target: string }[];
  readonly body: unknown;
}

export type Step =
  | { readonly do: 'append'; readonly on: Device; readonly drafts: readonly StepDraft[] }
  | { readonly do: 'redact'; readonly on: Device; readonly records: readonly string[]; readonly stamp: number }
  | { readonly do: 'share'; readonly on: Device; readonly to: Device; readonly records: readonly string[] }
  /** Moves the records' keys to another owner. They close here until the keys are handed back. */
  | { readonly do: 'move'; readonly on: Device; readonly records: readonly string[]; readonly to: Owner; readonly stamp: number }
  /** Gives the keys that wait here for the records' new owner to that owner's device, which takes them. */
  | { readonly do: 'hand'; readonly on: Device; readonly to: Device; readonly records: readonly string[] }
  /** Destroys the keys that waited here for the records' new owner, once they have them. */
  | { readonly do: 'handed'; readonly on: Device; readonly records: readonly string[] }
  | { readonly do: 'push'; readonly on: Device }
  | { readonly do: 'pull'; readonly on: Device }
  | { readonly do: 'cut'; readonly on: Device; readonly concept: string };

/** What a device shows of a record. A record's content is open, or closed for one of four reasons. */
export interface Row {
  readonly name: string;
  readonly concept: string;
  readonly author: string;
  readonly stamp: number;
  readonly entity: string;
  readonly refs: readonly { readonly role: string; readonly target: string }[];
  readonly content:
    | { readonly open: unknown }
    | 'sealed'
    | { readonly redacted: readonly string[] }
    | { readonly moved: readonly string[] }
    | 'invalid';
}

/** What a device shows after a step: its rows, and what a check of its whole log finds. */
export interface Shown {
  readonly rows: readonly Row[];
  readonly checked: number;
  readonly refused: number;
}

/** What a step said, and what each device shows after it. */
export interface Seen {
  readonly said: unknown;
  readonly a: Shown;
  readonly b: Shown;
}

export interface Run {
  readonly seed: number;
  readonly steps: readonly Step[];
  readonly seen: readonly Seen[];
}

// What the app on both devices holds, and who may write it. `tests/bisim.rs` has the same.

const CONCEPTS = ['note@1', 'task@1'];

/** A device's door: notes, tasks and key moves, from anyone. */
export const door = (r: Rec): string | null =>
  CONCEPTS.includes(r.concept) || r.concept === KEY_MOVE ? null : 'this log holds notes and tasks';

const isObj = (x: unknown): x is Readonly<Record<string, unknown>> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

/**
 * What a note and a task hold: a note its text, a task its title and whether it is done. Nothing else is read. A
 * secret reads as a note does, so that the door is what refuses it.
 */
export const content = (concept: string, { entity, body }: Content): Content => {
  if ((concept === 'note@1' || concept === 'secret@1') && isObj(body) && typeof body['text'] === 'string')
    return { entity, body: { text: body['text'] } };
  if (concept === 'task@1' && isObj(body) && typeof body['title'] === 'string' && typeof body['done'] === 'boolean')
    return { entity, body: { title: body['title'], done: body['done'] } };
  throw new Error(`not what a ${concept} holds`);
};

// Drawing the steps.

const ENTITIES = ['thing:1', 'thing:2', 'वस्तु:१'];
const TEXTS = ['a note', 'नमस्ते', '', 'two\nlines'];

/** The steps of one run. Most can be taken; some are refused, on purpose, and must be refused alike. */
export function stepsOf(seed: number, count = 16): Step[] {
  const r = mulberry32(seed);
  const chance = (p: number) => r() < p;
  const device = () => gen.pick(DEVICES)(r);
  const names: string[] = [];
  // The records each device may own, as far as the draw can tell: those it wrote, and those moved to it.
  const mine: Record<Device, string[]> = { a: [], b: [] };
  let stamp = 0;
  // Mostly the device's own records, which it can redact, share and move; now and then any record.
  const some = (on: Device): string[] => {
    const from = mine[on].length > 0 && chance(0.8) ? mine[on] : names;
    return [...new Set(Array.from({ length: gen.int(1, 2)(r) }, () => gen.pick(from)(r)))];
  };
  const draft = (): StepDraft => {
    const concept = chance(0.08) ? 'secret@1' : gen.pick(CONCEPTS)(r);
    const body =
      concept === 'task@1'
        ? { title: gen.pick(TEXTS)(r), done: chance(0.5), ...(chance(0.2) && { left: 'out' }) }
        : chance(0.08)
          ? { words: gen.pick(TEXTS)(r) }
          : { text: gen.pick(TEXTS)(r), ...(chance(0.2) && { at: [1.5, 1e21] }) };
    const refs =
      names.length > 0 && chance(0.3)
        ? [{ role: gen.pick(['supersedes', 'made-from'])(r), target: gen.pick(names)(r) }]
        : [];
    // Now and then a stamp that an earlier record has too.
    return { concept, stamp: chance(0.15) ? Math.max(1, stamp) : ++stamp, entity: gen.pick(ENTITIES)(r), refs, body };
  };
  const steps: Step[] = [];
  while (steps.length < count) {
    const pick = r();
    const on = device();
    const other = on === 'a' ? 'b' : 'a';
    if (pick < 0.4 || names.length === 0) {
      const drafts = Array.from({ length: gen.int(1, 3)(r) }, draft);
      // A record is named by the step that writes it, which is the next.
      const n = steps.length;
      steps.push({ do: 'append', on, drafts });
      drafts.forEach((_, i) => names.push(`${n}.${i}`));
      // A secret, or a body that does not read, refuses the whole append; otherwise the device owns what it wrote.
      const taken = drafts.every((d) => d.concept !== 'secret@1' && (d.concept === 'task@1' || 'text' in (d.body as object)));
      if (taken) drafts.forEach((_, i) => mine[on].push(`${n}.${i}`));
    } else if (pick < 0.46) {
      const records = some(on);
      steps.push({ do: 'redact', on, records, stamp: ++stamp });
      mine[on] = mine[on].filter((name) => !records.includes(name));
    }
    else if (pick < 0.56) {
      // Keys open only what is held, so most shares follow the sync that brings the records over.
      if (chance(0.7)) steps.push({ do: 'push', on }, { do: 'pull', on: other });
      steps.push({ do: 'share', on, to: other, records: some(on) });
    } else if (pick < 0.68) {
      // A device that has written something moves it, mostly; now and then any record, to be refused.
      const by: Device = mine[on].length > 0 ? on : other;
      const records = mine[by].length > 0 && chance(0.85) ? [gen.pick(mine[by])(r)] : some(by);
      const to: Owner = chance(0.25) ? 'c' : by === 'a' ? 'b' : 'a';
      steps.push({ do: 'move', on: by, records, to, stamp: ++stamp });
      mine[by] = mine[by].filter((name) => !records.includes(name));
      if (to !== 'c') mine[to].push(...records);
      // The new owner takes the keys only once it holds the move, so most moves are followed by that sync, and
      // the hand over; then, now and then, the keys that waited for it are destroyed.
      if (to !== 'c' && chance(0.75)) {
        steps.push({ do: 'push', on: by }, { do: 'pull', on: to }, { do: 'hand', on: by, to, records });
        if (chance(0.5)) steps.push({ do: 'handed', on: by, records });
      }
    } else if (pick < 0.79) steps.push({ do: 'push', on });
    else if (pick < 0.92) steps.push({ do: 'pull', on });
    else steps.push({ do: 'cut', on, concept: gen.pick(CONCEPTS)(r) });
  }
  return steps.slice(0, count);
}

// Naming records, and putting what a device shows in its normal form.

/** The names of records by id, and back. A run keeps one, as both devices hold the same records. */
export class Names {
  private readonly byId = new Map<string, string>();
  private readonly byName = new Map<string, string>();

  add(name: string, id: string): void {
    this.byId.set(id, name);
    this.byName.set(name, id);
  }
  /** The id a step means by a name. A name that wrote nothing means an id that nothing has. */
  id(name: string): string {
    return this.byName.get(name) ?? `nothing named ${name}`;
  }
  /** The name of the record with this id. An id that no step wrote is shown as `unnamed`, and differs between the two. */
  name(id: string): string {
    return this.byId.get(id) ?? (id.startsWith('nothing named ') ? id : `unnamed ${id}`);
  }
  /** Names the key moves among these records, each by what it moves and the step it follows. */
  learn(records: readonly Pick<Rec, 'id' | 'concept' | 'refs'>[]): void {
    let more = true;
    while (more) {
      more = false;
      for (const { id, concept, refs } of records) {
        const [moves, under] = refs;
        if (concept !== KEY_MOVE || this.byId.has(id) || moves?.role !== 'moves' || under?.role !== 'under') continue;
        if (!this.byId.has(moves.target) || !this.byId.has(under.target)) continue;
        this.add(`move ${this.name(moves.target)} under ${this.name(under.target)}`, id);
        more = true;
      }
    }
  }
}

/** Sorted, by the order of the code points of each name. */
export const sorted = (names: readonly string[]): string[] => [...names].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));

const authors = new Map(OWNERS.map((o) => [signerOf(secretOf(o)).author, o] as const));
const authorName = (hex: string): string => authors.get(hex) ?? hex;

function rowOf(names: Names, r: Rec): Row {
  const body = isObj(r.body) ? r.body : {};
  const content: Row['content'] =
    body['@sealed'] === true
      ? 'sealed'
      : Array.isArray(body['@redacted'])
        ? { redacted: sorted((body['@redacted'] as string[]).map((id) => names.name(id))) }
        : Array.isArray(body['@moved'])
          ? { moved: sorted((body['@moved'] as string[]).map((id) => names.name(id))) }
          : '@invalid' in body
            ? 'invalid'
            : r.concept === KEY_MOVE
              ? // Its signature covers the ids, which differ: that it is signed is what both can show.
                { open: { to: typeof body['to'] === 'string' ? authorName(body['to']) : body['to'], signed: typeof body['signature'] === 'string' } }
              : { open: r.body };
  return {
    name: names.name(r.id),
    concept: r.concept,
    author: authorName(r.author),
    stamp: r.stamp,
    entity: r.entity,
    refs: r.refs.map(({ role, target }) => ({ role, target: names.name(target) })),
    content,
  };
}

// The system: two sealed logs and a remote, in this package.

/** Two devices of this package, and the remote they share. */
export class TwoDevices {
  private constructor(
    private readonly logs: Readonly<Record<Device, SealedLog>>,
    private readonly remote: Remote,
    private readonly names: Names,
    private readonly places: Partial<Record<Device, Place>> = {},
  ) {}

  static async open(): Promise<TwoDevices> {
    const one = (d: Device) =>
      SealedLog.open({ engine: memoryEngine(), vault: memoryVault(), signer: signerOf(secretOf(d)), door, content });
    return new TwoDevices({ a: await one('a'), b: await one('b') }, memoryRemote(), new Names());
  }

  /** Takes the `n`th step of a run, and gives what it said. A refused step says only that. */
  async take(n: number, step: Step): Promise<unknown> {
    const log = this.logs[step.on];
    const ids = (records: readonly string[]) => records.map((name) => this.names.id(name));
    try {
      switch (step.do) {
        case 'append': {
          const drafts = step.drafts.map((d) => ({ ...d, refs: d.refs.map((ref) => ({ ...ref, target: this.names.id(ref.target) })) }));
          const made = await log.append(drafts);
          made.forEach((id, i) => this.names.add(`${n}.${i}`, id));
          return { wrote: made.map((id) => this.names.name(id)) };
        }
        case 'redact': {
          const { moved, left } = await log.redact(ids(step.records), { stamp: step.stamp });
          return { moved: sorted(moved.map((id) => this.names.name(id))), left: sorted(left.map((id) => this.names.name(id))) };
        }
        case 'share': {
          const keys = await log.keys(ids(step.records));
          const { taken, refused } = await this.logs[step.to].accept(keys);
          return { given: keys.size, taken, refused: sorted(refused.map((id) => this.names.name(id))) };
        }
        case 'move': {
          const to = signerOf(secretOf(step.to)).author;
          const { moved, left } = await log.move(ids(step.records), { stamp: step.stamp, to });
          return { moved: sorted(moved.map((id) => this.names.name(id))), left: sorted(left.map((id) => this.names.name(id))) };
        }
        case 'hand': {
          const keys = await log.handover(ids(step.records));
          const { taken, refused } = await this.logs[step.to].accept(keys);
          return { given: sorted([...keys.keys()].map((id) => this.names.name(id))), taken, refused: sorted(refused.map((id) => this.names.name(id))) };
        }
        case 'handed':
          await log.handed(ids(step.records));
          return 'handed';
        case 'push':
          return { sent: (await log.push(this.remote)).sent };
        case 'pull': {
          const pulled = await log.pull(this.remote, this.places[step.on]);
          this.places[step.on] = pulled.place;
          return { taken: pulled.taken, refused: pulled.refused.length, waiting: pulled.waiting.length };
        }
        case 'cut':
          await log.cut(step.concept);
          return 'cut';
      }
    } catch {
      return 'refused';
    }
  }

  /** What each device shows now. */
  async seen(said: unknown): Promise<Seen> {
    const all = await Promise.all(DEVICES.map((d) => this.logs[d].scan({})));
    this.names.learn(all.flat());
    const shown = async (d: Device, records: readonly Rec[]): Promise<Shown> => {
      const { records: checked, refused } = await this.logs[d].verify();
      const rows = records.map((r) => rowOf(this.names, r)).sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
      return { rows, checked, refused: refused.length };
    };
    return { said, a: await shown('a', all[0] ?? []), b: await shown('b', all[1] ?? []) };
  }
}

/** Takes a run's steps on this package's two devices, and gives what was seen after each. */
export async function runOf(seed: number): Promise<Run> {
  const steps = stepsOf(seed);
  const devices = await TwoDevices.open();
  const seen: Seen[] = [];
  for (const [n, step] of steps.entries()) seen.push(await devices.seen(await devices.take(n, step)));
  return { seed, steps, seen };
}

/** The seeds of `bisim.json`. */
export const SEEDS: readonly number[] = Array.from({ length: 24 }, (_, i) => i + 1);

/** `bisim.json`'s text: each step, and what was seen after it, on a line of its own, so a change shows as the lines it touches. */
export const fileOf = (runs: readonly Run[]): string =>
  `[\n${runs
    .map(
      ({ seed, steps, seen }) =>
        `{"seed": ${seed},\n "steps": [\n  ${steps.map((s) => JSON.stringify(s)).join(',\n  ')}],\n "seen": [\n  ${seen.map((s) => JSON.stringify(s)).join(',\n  ')}]}`,
    )
    .join(',\n')}\n]\n`;
