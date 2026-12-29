import { describe, expect, it } from 'vitest';

import { environment, simulatedEnvironment, withEnvironment } from '../src/environment.ts';
import { createPairingNonce } from '../src/pairing.ts';

/** The clock and randomness seam (ADR-27 §7; PLAN M28-3). */
describe('the environment', () => {
  it('is the wall clock and real entropy unless a run swaps it, and comes back after', async () => {
    const before = environment();
    expect(Math.abs(before.now() - Date.now())).toBeLessThan(1000);
    const sim = simulatedEnvironment(7, 1_000);
    await withEnvironment(sim, async () => {
      expect(environment().now()).toBe(1_000);
      sim.advance(500);
      expect(environment().now()).toBe(1_500);
    });
    expect(environment()).toBe(before);
    await expect(
      withEnvironment(sim, async () => {
        throw new Error('a run that fails');
      }),
    ).rejects.toThrow('a run that fails');
    expect(environment()).toBe(before);
  });

  it('gives the same randomness for the same seed, to the code that reads it', async () => {
    const nonces = (seed: number) =>
      withEnvironment(simulatedEnvironment(seed, 0), async () => [
        createPairingNonce(),
        createPairingNonce(),
      ]);
    expect(await nonces(3)).toEqual(await nonces(3));
    expect(await nonces(3)).not.toEqual(await nonces(4));
    expect(() => simulatedEnvironment(1, 0).advance(-1)).toThrow(RangeError);
  });
});
