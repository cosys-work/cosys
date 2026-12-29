import { describe, expect, it } from 'vitest';

import { inclusionProof, manifestRoot, verifyInclusion, wasInput } from '../src/manifest.ts';
import { derivedAnswers, RETRAIN_WITHIN_DAYS } from '../src/erasure.ts';
import { erasureReceiptPayloadSchema } from '../src/deps.ts';

/** A derived artifact's inputs, and the erasure lookup (ADR-27 §3, rule 2; PLAN M28-2). */
const ids = (n: number) =>
  Array.from({ length: n }, (_, i) => `01K9${String(i).padStart(22, '0')}`);

describe('an input manifest', () => {
  it('has one root for one set of inputs, whatever their order or repeats', () => {
    const inputs = ids(7);
    expect(manifestRoot([...inputs].reverse())).toBe(manifestRoot(inputs));
    expect(manifestRoot([...inputs, inputs[0]!])).toBe(manifestRoot(inputs));
    expect(manifestRoot(inputs.slice(1))).not.toBe(manifestRoot(inputs));
    expect(manifestRoot([])).toMatch(/^[0-9a-f]{64}$/);
  });

  it('proves each input against the root, and no row that was not one', () => {
    for (const n of [1, 2, 3, 8, 13]) {
      const inputs = ids(n);
      const root = manifestRoot(inputs);
      for (const id of inputs)
        expect(verifyInclusion(root, id, inclusionProof(inputs, id)!), `${n}`).toBe(true);
      expect(inclusionProof(inputs, 'not-an-input')).toBeNull();
      const proof = inclusionProof(inputs, inputs[0]!)!;
      expect(verifyInclusion(root, 'not-an-input', proof)).toBe(false);
      // Against another set's root, the same proof proves nothing.
      expect(verifyInclusion(manifestRoot([...inputs, 'zz-extra']), inputs[0]!, proof)).toBe(false);
    }
  });

  it('answers "was this row an input" with the proof the asker can check', () => {
    const inputs = ids(5);
    const answer = wasInput(inputs, inputs[3]!);
    expect(answer.input).toBe(true);
    if (answer.input) expect(verifyInclusion(answer.root, inputs[3]!, answer.proof)).toBe(true);
    expect(wasInput(inputs, ids(9)[8]!)).toEqual({ input: false });
  });
});

describe('what the receipt says about derived artifacts', () => {
  const now = Date.parse('2026-11-11T00:00:00Z');
  const artifacts = [
    { row: 'agg', kind: 'derived:aggregate', inputs: ids(4) },
    { row: 'model', kind: 'derived:model', inputs: ids(3) },
    { row: 'other', kind: 'derived:aggregate', inputs: ['someone-else'] },
  ];

  it('rebuilds an artifact a removed row fed, retires and retrains a model, and leaves the rest', () => {
    const answers = derivedAnswers(artifacts, [ids(4)[1]!], now);
    expect(answers).toEqual([
      { artifact: 'agg', kind: 'derived:aggregate', action: 'rebuilt' },
      {
        artifact: 'model',
        kind: 'derived:model',
        action: 'retired',
        retrainBy: new Date(now + RETRAIN_WITHIN_DAYS * 86_400_000).toISOString(),
      },
    ]);
    expect(derivedAnswers(artifacts, ['nothing'], now)).toEqual([]);
  });

  it('is a field of the signed receipt, a retired model with its date and a rebuilt one without', () => {
    const field = erasureReceiptPayloadSchema.shape.derived.unwrap();
    expect(field.safeParse(derivedAnswers(artifacts, [ids(4)[1]!], now)).success).toBe(true);
    expect(
      field.safeParse([{ artifact: 'model', kind: 'derived:model', action: 'retired' }]).success,
    ).toBe(false);
    expect(field.safeParse([]).success).toBe(false);
  });
});
