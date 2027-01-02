import { describe, expect, it } from 'vitest';

import { accepts, planRelease, rangeFor, rangeProblems } from '../../scripts/lib/versions.mjs';

const here = (bridgeAsks = '^1.3.2', peerAt = '1.3.2') =>
  new Map([
    ['@cosys/crypto', { version: '1.3.2', needs: {} }],
    ['@cosys/record', { version: '1.3.2', needs: {} }],
    ['@cosys/qr', { version: '1.3.2', needs: {} }],
    ['@cosys/peer', { version: peerAt, needs: { '@cosys/crypto': '1.3.2' } }],
    ['@cosys/bridge', { version: '1.3.2', needs: { '@cosys/crypto': '1.3.2', '@cosys/peer': bridgeAsks } }],
  ]);
const plan = (...args: Parameters<typeof planRelease>) => Object.fromEntries(planRelease(...args));

describe('what a release carries', () => {
  it('is the named package alone, though another uses it', () => {
    expect(plan(here(), ['@cosys/peer'], '1.3.3')).toEqual({ '@cosys/peer': '1.3.3' });
    expect(plan(here(), ['@cosys/peer'], '1.4.0')).toEqual({ '@cosys/peer': '1.4.0' });
  });

  it.each(['@cosys/crypto', '@cosys/record'])('is every package, at one version, for %s', (name) => {
    const all = Object.fromEntries([...here().keys()].map((each) => [each, '1.4.0']));
    expect(plan(here(), [name], '1.4.0')).toEqual(all);
    expect(plan(here(), [], '1.4.0')).toEqual(all);
  });

  it('takes along a package that refuses the new version, at its own next patch', () => {
    const both = (version: string) => ({ '@cosys/peer': version, '@cosys/bridge': '1.3.3' });
    expect(plan(here(), ['@cosys/peer'], '2.0.0')).toEqual(both('2.0.0'));
    expect(plan(here('1.3.2'), ['@cosys/peer'], '1.3.5')).toEqual(both('1.3.5'));
  });

  it('follows those along to the packages that refuse them in turn', () => {
    const packages = here('1.3.2').set('@cosys/app', { version: '1.0.0', needs: { '@cosys/bridge': '1.3.2' } });
    expect(plan(packages, ['@cosys/peer'], '1.3.3')).toMatchObject({ '@cosys/app': '1.0.1' });
  });

  it('refuses an unknown name, and a version that any package is already at or past', () => {
    expect(() => planRelease(here(), ['@cosys/nope'], '1.4.0')).toThrow('there is no @cosys/nope');
    expect(() => planRelease(here(), ['@cosys/qr'], '1.3.2')).toThrow('is not after it');
    // peer went ahead on its own, so the next version for all has to be past it.
    expect(() => planRelease(here('^1.3.2', '1.3.10'), ['@cosys/crypto'], '1.3.9')).toThrow('@cosys/peer is at 1.3.10');
  });
});

describe('InQ stays with the PenLog it was tested with', () => {
  const both = (asks: string, penlogAt: string) =>
    here()
      .set('@cosys/penlog', { version: penlogAt, needs: { '@cosys/crypto': '1.3.2' } })
      .set('@cosys/inq', { version: '1.0.0', needs: { '@cosys/penlog': asks } });

  it('is named exactly by InQ, and by a range by any other', () => {
    expect(rangeFor('@cosys/penlog', '1.4.0', '@cosys/inq')).toBe('1.4.0');
    expect(rangeFor('@cosys/penlog', '1.4.0', '@cosys/bridge')).toBe('^1.4.0');
    expect(rangeFor('@cosys/meta', '1.4.0', '@cosys/inq')).toBe('^1.4.0');
  });

  it('is not taken along by a release of PenLog, whatever its version', () => {
    for (const next of ['1.4.1', '1.5.0', '2.0.0'])
      expect(plan(both('1.4.0', '1.4.0'), ['@cosys/penlog'], next)).toEqual({ '@cosys/penlog': next });
  });

  it('may be behind, and may not be a range or ahead', () => {
    expect(rangeProblems(both('1.4.0', '2.0.0'))).toEqual([]);
    expect(rangeProblems(both('^1.4.0', '1.4.0'))).toHaveLength(1);
    expect(rangeProblems(both('1.5.0', '1.4.0'))).toHaveLength(1);
  });
});

it('names crypto and record exactly, and any other by a range', () => {
  expect(rangeFor('@cosys/crypto', '1.4.0')).toBe('1.4.0');
  expect(rangeFor('@cosys/record', '1.4.0')).toBe('1.4.0');
  expect(rangeFor('@cosys/peer', '1.4.0')).toBe('^1.4.0');
});

it('reads a range as npm does', () => {
  expect(['1.3.2', '1.3.10', '1.10.0'].every((version) => accepts('^1.3.2', version))).toBe(true);
  expect(['1.3.1', '1.2.9', '2.0.0'].some((version) => accepts('^1.3.2', version))).toBe(false);
  expect(accepts('1.3.2', '1.3.3')).toBe(false);
});

it('finds a package that asks for a version of another that is not here', () => {
  expect(rangeProblems(here('^1.3.2', '1.3.9'))).toEqual([]);
  expect(rangeProblems(here('^1.3.2', '2.0.0'))).toEqual([
    '@cosys/bridge asks for @cosys/peer ^1.3.2, and it is at 2.0.0',
  ]);
});
