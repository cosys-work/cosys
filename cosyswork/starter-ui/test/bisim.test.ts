/**
 * Every kind of screen, held to a plain list. Each system is two people on two devices, who write at the
 * same time and sync now and then. After every step, both screens and the rows both devices hold must be
 * the ones the plain list has, so that two equal mistakes do not pass.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { bisimulate } from '@app/bisim';
import * as fc from 'fast-check';
import { expect, test } from 'vitest';

import { candidates } from './candidates.ts';
import { devices, plain, type Step } from './devices.ts';

async function play(steps: readonly Step[]): Promise<void> {
  const systems = [plain()];
  for (const candidate of candidates) systems.push(await devices(candidate));
  await bisimulate(systems, steps);
}

const traces = join(import.meta.dirname, 'traces');
test.each(readdirSync(traces))('the saved steps in %s', { timeout: 60_000 }, async (file) => {
  await play(JSON.parse(readFileSync(join(traces, file), 'utf8')));
});

const who = fc.constantFrom(0 as const, 1 as const);
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ who, do: fc.constantFrom('add' as const, 'enter' as const), title: fc.constantFrom('Milk', 'Rice', 'Tea', ' ', 'चिया') }) },
  { weight: 4, arbitrary: fc.record({ who, do: fc.constantFrom('toggle' as const, 'remove' as const), nth: fc.nat(3) }) },
  { weight: 2, arbitrary: fc.record({ who, do: fc.constant('filter' as const), to: fc.constantFrom('All' as const, 'To do' as const, 'Done' as const) }) },
  { weight: 3, arbitrary: fc.constant({ do: 'sync' } as const) },
);
test('any steps at all', { timeout: 180_000 }, async () => {
  // Save a failing sequence as a file in `traces` to keep checking it. BISIM_RUNS=500 looks harder.
  await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 12 }), play), { numRuns: Number(process.env.BISIM_RUNS ?? 15) });
});

test.each(candidates)('$name shows a problem, and it goes with the next thing that works', async ({ open, screens }) => {
  const view = await open(undefined, screens);
  view.host.fail = 'The disk is full.';
  await view.type('Milk');
  await view.press('Add');
  expect(view.read()).toContain('words The disk is full.');
  expect(view.read()).toContain('field What needs doing?: Milk');
  view.host.fail = null;
  await view.press('Add');
  expect(view.read()).not.toContain('words The disk is full.');
  expect(view.read()).toContain('check Milk');
  expect(view.read()).toContain('field What needs doing?: ');
  view.close();
});

test.each(candidates)('two people pair on $name', async ({ open, screens }) => {
  const view = await open(undefined, screens);
  await view.press('Invite someone');
  expect(view.read()).toContain('words Write your name first, so they know who you are.');
  await view.type('Asha', 'Your name');
  await view.type('not a relay', 'Relay, if you use one');
  await view.press('Save');
  expect(view.read()).toContain('words The address of a relay starts with ws:// or wss://.');
  expect(view.read()).toContain('field Your name: Asha');
  await view.type('', 'Relay, if you use one');
  await view.press('Save');
  await view.press('Invite someone');
  const invite = view.read().find((line) => line.startsWith('code Your invite: '))!.slice('code Your invite: '.length);
  expect(invite.length).toBeGreaterThan(100);
  await view.press('Cancel');
  await view.type(invite, 'An invite you were given');
  await view.press('Join');
  expect(view.read()).toContain('words That is your own invite. Give it to someone else.');
  expect(view.read()).toContain(`field An invite you were given: ${invite}`);
  view.close();
});
