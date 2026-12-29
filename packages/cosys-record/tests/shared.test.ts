import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.resetModules());

/** A second copy of the package in this process: the same module, evaluated again. */
async function another() {
  vi.resetModules();
  return { kinds: await import('../src/kinds.ts'), views: await import('../src/views.ts') };
}

it('a kind registered through one copy is known to the other', async () => {
  const app = await another();
  const peers = await another();
  expect(peers.kinds.registerKinds).not.toBe(app.kinds.registerKinds);

  app.kinds.registerKinds('two_copies', { two_copies_note: { travels: true } });
  expect(peers.kinds.travelsUnderGrant('two_copies_note')).toBe(true);
  expect(peers.kinds.modalityOf('two_copies_note')).toBe('two_copies');
  expect(peers.kinds.isKind('tombstone')).toBe(true);
});

it('two copies that disagree about a kind say so', async () => {
  const app = await another();
  const peers = await another();
  app.kinds.registerKinds('two_copies', { two_copies_secret: { travels: false } });
  expect(() =>
    peers.kinds.registerKinds('two_copies', { two_copies_secret: { travels: true } }),
  ).toThrow('twice, differently');
});
