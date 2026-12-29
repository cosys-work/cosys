import { createSignal, flush } from 'solid-js';
import { expect, test } from 'vitest';

test('these tests run the Solid that updates, and not its server build', () => {
  const [count, setCount] = createSignal(0);
  setCount(1);
  flush();
  expect(count()).toBe(1);
});
