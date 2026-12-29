import { describe, it } from 'vitest';

import { BLOB_STORE_CONFORMANCE, createMemoryBlobStores } from '../src/blob-store.ts';

/** The in-memory store against the suite every `BlobStore` passes (PLAN M26-2). */
describe('the in-memory blob store', () => {
  const open = createMemoryBlobStores();
  for (const conformance of BLOB_STORE_CONFORMANCE) {
    it(conformance.name, () => conformance.run({ open }));
  }
});
