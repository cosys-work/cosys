import { hash, schema } from './fixture.test-util.ts';
import { Engine, memoryStore, type Access, type Store } from '../src/index.ts';

export const everyone: Access = { may: () => true };

export function engineOf(store: Store = memoryStore(), access: Access = everyone) {
  let t = 0;
  return new Engine({ schema, store, access, hash, now: () => ++t, authentic: () => true });
}
