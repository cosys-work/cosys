/**
 * This package's side of the bisimulation with the `cosys-penlog` crate (`vectors/bisim.ts`). The runs in
 * `bisim.json` are drawn as they were, and this package still shows what is written there after every step. The
 * crate's `tests/bisim.rs` holds itself to the same file.
 */

import { readFileSync, writeFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { fileOf, runOf, SEEDS, stepsOf, type Run } from '../../vectors/bisim.ts';

const file = new URL('../../vectors/bisim.json', import.meta.url);
// Asked for, the runs are taken again and written down; the tests below then read what was written.
if (process.env['PENLOG_BISIM'] === 'write') {
  const runs: Run[] = [];
  for (const seed of SEEDS) runs.push(await runOf(seed));
  writeFileSync(file, fileOf(runs));
}
const runs = JSON.parse(readFileSync(file, 'utf8')) as Run[];

describe('the bisimulation with the crate', () => {
  it('has a run for every seed, drawn as it was', () => {
    expect(runs.map((run) => run.seed)).toEqual(SEEDS);
    for (const run of runs) expect(stepsOf(run.seed)).toEqual(run.steps);
  });

  it('takes every kind of step, and refuses some', () => {
    const kinds = new Set(runs.flatMap((run) => run.steps.map((step) => step.do)));
    expect([...kinds].sort()).toEqual(['append', 'cut', 'hand', 'handed', 'move', 'pull', 'push', 'redact', 'share']);
    const said = runs.flatMap((run) => run.seen.map((seen) => seen.said));
    expect(said.filter((s) => s === 'refused').length).toBeGreaterThan(5);
    expect(said.filter((s) => s !== 'refused').length).toBeGreaterThan(said.length / 2);
  });

  it('moves keys to the other device, which opens what they open, and to an owner that neither holds', () => {
    const steps = runs.flatMap((run) => run.steps.map((step, n) => ({ step, seen: run.seen[n] })));
    const moved = steps.filter(({ step, seen }) => step.do === 'move' && seen?.said !== 'refused');
    expect(moved.some(({ step }) => step.do === 'move' && step.to === 'c')).toBe(true);
    expect(moved.some(({ step }) => step.do === 'move' && step.to !== 'c')).toBe(true);
    const handed = steps.filter(({ step, seen }) => step.do === 'hand' && (seen?.said as { taken?: number }).taken);
    expect(handed.length).toBeGreaterThan(2);
    const closed = steps.flatMap(({ seen }) => [...(seen?.a.rows ?? []), ...(seen?.b.rows ?? [])].map((row) => row.content));
    expect(closed.some((c) => typeof c === 'object' && 'moved' in c)).toBe(true);
  });

  it.each(SEEDS)('shows what is written after every step of run %i', async (seed) => {
    const run = runs.find((r) => r.seed === seed) as Run;
    const { seen } = await runOf(seed);
    for (const [n, step] of run.steps.entries())
      expect(seen[n], `after step ${n}, ${JSON.stringify(step)}`).toEqual(run.seen[n]);
  });
});
