/**
 * The page and the phone, used in the same way step by step. After each step both must show the same
 * things, and those must be the ones a plain list would show, so that two equal mistakes do not pass.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as fc from 'fast-check';
import { expect, test } from 'vitest';

import { openPage, openPhone, type View } from './views.ts';

type Step =
  | { do: 'add'; title: string }
  | { do: 'enter'; title: string }
  | { do: 'toggle'; nth: number }
  | { do: 'remove'; nth: number }
  | { do: 'filter'; to: 'All' | 'To do' | 'Done' };

/** The app as anyone would describe it: an array, and the choice of what to see of it. */
function plain() {
  let items: { title: string; done: boolean }[] = [];
  let to = 'All';
  const seen = () => items.filter(({ done }) => to === 'All' || done === (to === 'Done'));
  return {
    seen,
    step(step: Step) {
      if (step.do === 'filter') to = step.to;
      else if (step.do === 'add' || step.do === 'enter') {
        if (step.title.trim()) items.push({ title: step.title.trim(), done: false });
      } else {
        const item = seen()[step.nth];
        if (item && step.do === 'toggle') item.done = !item.done;
        if (item && step.do === 'remove') items = items.filter((one) => one !== item);
      }
    },
    screen() {
      const left = items.filter(({ done }) => !done).length;
      return [
        'title Shared list', 'field What needs doing?: ', 'button Add',
        ...['All', 'To do', 'Done'].map((name) => `button ${name}${name === to ? ' (chosen)' : ''}`),
        ...seen().flatMap(({ title, done }) => [`check ${title}${done ? ' (on)' : ''}`, `button Remove: ${title}`]),
        `words ${left === 0 ? 'Nothing left to do.' : `${left} left to do.`}`,
      ];
    },
  };
}

/** Which of the things with this name the `nth` one in sight is. */
const place = (seen: readonly { title: string }[], nth: number) =>
  seen.slice(0, nth).filter(({ title }) => title === seen[nth]!.title).length;

async function act(view: View, step: Step, seen: readonly { title: string }[]) {
  if (step.do === 'filter') return view.press(step.to);
  if (step.do === 'add' || step.do === 'enter') {
    await view.type(step.title);
    return step.do === 'add' ? view.press('Add') : view.enter();
  }
  const item = seen[step.nth];
  if (!item) return;
  return view.press(step.do === 'toggle' ? item.title : `Remove: ${item.title}`, place(seen, step.nth));
}

async function play(steps: readonly Step[]) {
  const expected = plain();
  const views = [await openPage(), await openPhone()];
  try {
    for (const view of views) expect(view.read()).toEqual(expected.screen());
    for (const [at, step] of steps.entries()) {
      const seen = expected.seen().map((item) => ({ ...item }));
      expected.step(step);
      for (const [n, view] of views.entries()) {
        await act(view, step, seen);
        expect(view.read(), `${n === 0 ? 'the page' : 'the phone'} after step ${at}, ${JSON.stringify(step)}`).toEqual(expected.screen());
      }
    }
  } finally {
    for (const view of views) view.close();
  }
}

const traces = join(import.meta.dirname, 'traces');
test.each(readdirSync(traces))('the saved steps in %s', async (file) => {
  await play(JSON.parse(readFileSync(join(traces, file), 'utf8')));
});

const title = fc.constantFrom('Milk', 'Rice', 'Tea', ' ', 'चिया');
const nth = fc.nat(3);
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ do: fc.constantFrom('add' as const, 'enter' as const), title }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constantFrom('toggle' as const, 'remove' as const), nth }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('filter' as const), to: fc.constantFrom('All' as const, 'To do' as const, 'Done' as const) }) },
);
test('any steps at all', { timeout: 120_000 }, async () => {
  // Save a failing sequence as a file in `traces` to keep checking it.
  await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 20 }), play), { numRuns: 40 });
});

test('a problem shows on both, and goes with the next thing that works', async () => {
  for (const view of [await openPage(), await openPhone()]) {
    view.host.fail = 'The disk is full.';
    await view.type('Milk');
    await view.press('Add');
    expect(view.read()).toContain('words The disk is full.');
    expect(view.read()).toContain('field What needs doing?: Milk');
    view.host.fail = null;
    await view.press('Add');
    expect(view.read()).not.toContain('words The disk is full.');
    expect(view.read()).toContain('check Milk');
    view.close();
  }
});
