import { expect, it } from 'vitest';

import { withoutEndSlashes } from '../../src/kernel/address.ts';

it('takes the slashes off the end of an address and leaves the rest', () => {
  expect(withoutEndSlashes('https://couch.test/db')).toBe('https://couch.test/db');
  expect(withoutEndSlashes('https://couch.test/db///')).toBe('https://couch.test/db');
  expect(withoutEndSlashes('///')).toBe('');
  expect(withoutEndSlashes('')).toBe('');
  expect(withoutEndSlashes(`${'/'.repeat(1_000_000)}x`)).toHaveLength(1_000_001);
});
