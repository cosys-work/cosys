/**
 * What a backend is: two verbs. `append` adds records and `scan` reads them back; there is no verb
 * that changes or removes one, so a backend cannot leave the monotone side by itself. Every
 * decision (what a read means, what waits for a commitment, who may ask) is made above it.
 *
 * `storeLaws` in `@cosys/prismql/testing` states what a backend owes, and any backend runs it.
 *
 * @module
 */

import { PenLog, type Rec } from '@cosys/meta';

import { canonicalJson } from './json.ts';

/** Which records to read: every key given must hold. An empty list matches nothing. */
export interface Scan {
  readonly concepts?: readonly string[];
  readonly entities?: readonly string[];
  readonly ids?: readonly string[];
  /** Records with a ref to one of these. */
  readonly targets?: readonly string[];
}

/** Where records are kept. Records are only ever added. */
export interface Store {
  /**
   * Adds records. A record already held is a no-op, so a retry is safe. A different record under a
   * held id is refused with a `PenError`, and the held one stays.
   */
  append(records: readonly Rec[]): Promise<void>;
  /** The records that match, in any order. A record is seen by every scan after its append. */
  scan(scan: Scan): Promise<Rec[]>;
  /**
   * Set by a store that signs and names its records itself, as a sealed PenLog does. PrismQL then hands it what a record
   * says, and `append` takes commitments alone.
   */
  readonly signs?: SigningStore;
  /** Set by a store that ends a record only at a request, as every PenLog does. A schema then names the request's concept. */
  readonly endsAtRequest?: true;
}

/** The part of a store that signs and names what it is given. */
export interface SigningStore {
  /** The one key that writes here, or `null` where nothing can be written. */
  readonly author: string | null;
  /** Adds one record, and gives it back with the id and author it now has. */
  add(record: Omit<Rec, 'id' | 'author'>): Promise<Rec>;
}

/** What PrismQL can be given to keep its records in: a store, or anything that has one, as every open PenLog does. */
export type HasStore = Store | { readonly store: Store };

/** The store itself, of whichever of the two was given. */
export const storeOf = (x: HasStore): Store => ('store' in x ? x.store : x);

/** The scan as a test on one record: what every backend's answer is compared with. */
export const inScan = (s: Scan, r: Rec): boolean =>
  (s.concepts === undefined || s.concepts.includes(r.concept)) &&
  (s.entities === undefined || s.entities.includes(r.entity)) &&
  (s.ids === undefined || s.ids.includes(r.id)) &&
  (s.targets === undefined || r.refs.some((x) => s.targets?.includes(x.target)));

/** A store in memory: a pen log and nothing else. */
export function memoryStore(): Store {
  let log = PenLog.empty();
  return {
    append: async (records) => {
      // Kept as its own copy with sorted keys: one content is one record, however it was spelled.
      log = log.appendAll(records.map((r) => JSON.parse(canonicalJson(r)) as Rec));
    },
    scan: async (s) => log.records().filter((r) => inScan(s, r)),
  };
}
