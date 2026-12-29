/** Two people who share a list: how each kind of screen shows it, and how anyone would describe it. */
import { canonical, type System } from '@app/bisim';
import { createMemoryHost, createNetwork } from '@app/host-memory';
import type { App } from '@app/model';

import type { candidates } from './candidates.ts';
import type { View } from './views.ts';

export type Who = 0 | 1;
export type Step =
  | { who: Who; do: 'add'; title: string }
  | { who: Who; do: 'enter'; title: string }
  | { who: Who; do: 'toggle'; nth: number }
  | { who: Who; do: 'remove'; nth: number }
  | { who: Who; do: 'filter'; to: 'All' | 'To do' | 'Done' }
  /** Both devices sync. Between two of these, neither knows what the other does. */
  | { do: 'sync' };

const NAMES = ['Asha', 'Bina'] as const;
const isMadeUp = (text: string) => /^(row\d+|person\d|[0-9A-HJKMNP-TV-Z]{26}|[0-9a-f]{64})$/.test(text);
/** Rows by the order they were written in, so two that are written one after the other must not share a moment. */
const moment = () => new Promise((next) => setTimeout(next, 2));

export async function until(done: () => boolean): Promise<void> {
  for (let tries = 0; !done(); tries += 1) {
    if (tries > 500) throw new Error('it never happened');
    await new Promise((next) => setTimeout(next, 5));
  }
}
/** Pairs two devices the way two people do, up to the numbers they compare. */
export async function pair(one: App, two: App, same = true): Promise<void> {
  await one.send({ type: 'invite' });
  const step = one.pairing();
  if (step.at !== 'invited') throw new Error(one.problem() ?? 'no invite');
  if (!(await two.send({ type: 'join', invite: step.invite }))) throw new Error(two.problem() ?? 'could not join');
  await until(() => one.pairing().at === 'comparing');
  if (JSON.stringify(one.pairing()) !== JSON.stringify(two.pairing())) throw new Error('the numbers differ');
  await one.send({ type: 'compared', same });
  await two.send({ type: 'compared', same });
}
export async function syncBoth(one: App, two: App): Promise<void> {
  await one.sync();
  await two.sync(); // the first may end a moment before the other side has kept what it was sent
}

/** Two devices with this kind of screen, paired, and used only through what is on it. */
export async function devices({ name, open, screens }: (typeof candidates)[number]): Promise<System<Step>> {
  const network = createNetwork();
  const views = [await open(createMemoryHost({ on: network.join() }), screens), await open(createMemoryHost({ on: network.join() }), screens)] as const;
  const [asha, bina] = views;
  const both = (work: () => unknown) => asha.during(() => bina.during(work));
  for (const [at, view] of views.entries()) {
    await view.type(NAMES[at]!, 'Your name');
    await view.press('Save');
  }
  await both(async () => {
    await pair(asha.app, bina.app);
    await syncBoth(asha.app, bina.app);
  });

  /** The part of the screen with the list, and the line that says how the other person was reached. */
  const screen = (view: View) => {
    const read = view.read();
    return read.slice(0, read.indexOf('heading People') + 3);
  };
  const kept = (view: View) =>
    [...view.host.rows.values()].filter(({ kind }) => kind.startsWith('list:') || kind === 'cosy:retract')
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map(({ id, kind, deviceId, targetId, payload }) => ({ id, kind, by: deviceId, targetId, body: JSON.parse(payload).body }));
  const items = (read: string[]) => read.flatMap((line) => /^check (.*?)( \(on\))?$/.exec(line)?.[1] ?? []);

  return {
    name,
    seen: () => canonical(views.map((view) => ({ screen: screen(view), kept: kept(view) })), isMadeUp),
    async take(step) {
      await moment();
      if (step.do === 'sync') return both(() => syncBoth(asha.app, bina.app));
      const view = views[step.who];
      if (step.do === 'filter') return view.press(step.to);
      if (step.do === 'add' || step.do === 'enter') {
        await view.type(step.title);
        return step.do === 'add' ? view.press('Add') : view.enter();
      }
      const title = items(view.read())[step.nth];
      if (title === undefined) return;
      // Which of the things with this title it is, among those that have the button.
      const item = view.app.shown()[step.nth]!;
      const before = view.app.shown().slice(0, step.nth).filter((one) => one.title === title && (step.do === 'toggle' || one.mine)).length;
      if (step.do === 'toggle') return view.press(title, before);
      if (item.mine) return view.press(`Remove: ${title}`, before);
    },
    close: () => views.forEach((view) => view.close()),
  };
}

/** The same two people, with no screens, no signatures and no network: a list of what each has heard. */
export function plain(): System<Step> {
  type Note = { id: string; kind: string; by: string; targetId: string | null; body: any };
  const people = [0, 1].map((at) => ({ key: `person${at}`, heard: [] as Note[], to: 'All' }));
  let count = 0;
  const listOf = ({ heard, key, to }: (typeof people)[number]) => {
    const gone = new Set(heard.map(({ targetId }) => targetId));
    const all = heard.filter(({ id, kind }) => kind === 'list:item' && !gone.has(id)).map(({ id, by, body }) => ({
      id, title: body.title as string, mine: by === key,
      done: heard.findLast((note) => note.kind === 'list:mark' && note.body.item === id)?.body.done ?? false,
    }));
    return { all, seen: all.filter(({ done }) => to === 'All' || done === (to === 'Done')) };
  };
  return {
    name: 'the plain list',
    async take(step) {
      if (step.do === 'sync') {
        const all = [...new Set(people.flatMap(({ heard }) => heard))].sort((a, b) => Number(a.id.slice(3)) - Number(b.id.slice(3)));
        for (const person of people) person.heard = [...all];
        return;
      }
      const person = people[step.who]!;
      const say = (kind: string, body: object, targetId: string | null = null) =>
        person.heard.push({ id: `row${(count += 1)}`, kind, by: person.key, targetId, body });
      if (step.do === 'filter') person.to = step.to;
      else if (step.do === 'add' || step.do === 'enter') {
        if (step.title.trim()) say('list:item', { title: step.title.trim() });
      } else {
        const item = listOf(person).seen[step.nth];
        if (item && step.do === 'toggle') say('list:mark', { item: item.id, done: !item.done });
        if (item?.mine && step.do === 'remove') say('cosy:retract', {}, item.id);
      }
    },
    seen: () =>
      canonical(people.map((person, at) => {
        const { all, seen } = listOf(person);
        const left = all.filter(({ done }) => !done).length;
        return {
          screen: [
            'title Shared list', 'field What needs doing?: ', 'button Add',
            ...['All', 'To do', 'Done'].map((name) => `button ${name}${name === person.to ? ' (chosen)' : ''}`),
            ...seen.flatMap(({ title, done, mine }) => [`check ${title}${done ? ' (on)' : ''}`, ...(mine ? [`button Remove: ${title}`] : [])]),
            `words ${left === 0 ? 'Nothing left to do.' : `${left} left to do.`}`,
            'heading People', `words ${NAMES[1 - at]}: up to date`, `button Stop sharing: ${NAMES[1 - at]}`,
          ],
          kept: person.heard,
        };
      }), isMadeUp),
  };
}
