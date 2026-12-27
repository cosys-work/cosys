/**
 * What a bridge remembers between runs: the {@link BridgeState} interface, the plain data behind
 * it, and an in-memory store.
 * @module
 */

import type { Received } from './inbox.ts';

/**
 * What a bridge remembers between runs (ADR-22 §2): which origins it has written, and the rows
 * it wrote for each, so a second run or a second copy of one foreign object writes nothing; which
 * foreign subject is which paired patient; and the items it is waiting on.
 *
 * **Deduplication is by origin**, as NIP-48's `proxy` tag deduplicates for Mostr. An origin is
 * the foreign identifier verbatim, so the same result exported twice, or fetched by two runs, is
 * one row. A corrected result is a new foreign object with a new identifier or version, and is
 * written as a new row beside the old, never over it.
 *
 * The production store is the service's (a file on the bridge's volume); this interface is what
 * the loop needs and the memory store is what the tests use.
 */
export interface BridgeState {
  /** The row ids written for `origin`, or `undefined` if the bridge has written nothing for it. */
  rowsFor(origin: string): Promise<readonly string[] | undefined>;
  /** That `rowIds` were written for `origin`, to `patient`, so an erasure can find them. */
  remember(origin: string, rowIds: readonly string[], patient: string): Promise<void>;
  /** The patient's key for a foreign subject, recorded when that patient paired with the bridge. */
  patientOf(subject: string): Promise<string | undefined>;
  /**
   * Pairs a subject with a patient: from a verified pairing assertion (`pairing.ts`), whose row id
   * is kept so the patient can revoke it, or directly by a clinic that knows its own patients.
   */
  pair(subject: string, patient: string, assertionId?: string): Promise<void>;
  /** Ends the pairing that `assertionId` made, if `patient` made it. */
  unpairByAssertion(assertionId: string, patient: string): Promise<boolean>;
  /** Records a one-time pairing code's digest the foreign side offered for a subject. */
  offerPairing(
    subject: string,
    digest: string,
    expiresAt: number,
    reusable?: boolean,
  ): Promise<void>;
  /** Spends an offered code: true once, for that subject, before it expires. */
  claimOffer(subject: string, digest: string, now: number): Promise<boolean>;
  /**
   * The codes still open, as their digests with their end, for the bridge's signed record: the
   * provisioning service opens one intake deposit for each (ADR-22 §4, `service/tick.ts`).
   */
  openOffers(
    now: number,
  ): Promise<
    readonly { readonly digest: string; readonly expiresAt: number; readonly reusable?: boolean }[]
  >;
  /** Every patient paired with this bridge now, by key: who may deposit to it. */
  patients(): Promise<readonly string[]>;
  /**
   * Whose mailboxes to read: every patient paired now, one who has unpaired but whose rows or items
   * the bridge may still hold, and one owed a receipt. An erasure request sent beside a revocation,
   * or whose receipt could not be delivered, is still found on the next run.
   */
  heardFrom(): Promise<readonly string[]>;
  /**
   * Every foreign subject paired now (`fhir:Patient/<id>`, `csv:<lab>/<n>`): what a bridge that
   * asks a foreign server for results asks about (ADR-22 §8). Never logged.
   */
  subjects(): Promise<readonly string[]>;
  /** Every item held for the next run. */
  deferred(): Promise<readonly Received<unknown>[]>;
  /** Holds an item for the next run, with the subject it is for when the codec knew it. */
  defer(item: Received<unknown>, reason: string, subject?: string): Promise<void>;
  /** Stops holding the item with this key, if one is held. */
  undefer(key: string): Promise<void>;
  /**
   * An erasure (PLAN M19-5): drops everything the bridge holds about `patient` and returns what it
   * dropped. The record of which origins it wrote for them, every subject paired with them now or
   * last, and every deferred item for those subjects. The bridge keeps no copy of a row it sent, so
   * this is the whole of it.
   *
   * With `requestId`, the row ids are kept as owed to that request, in the same save as the
   * removal, until `markAnswered`: a receipt that could not be delivered is sent again with the
   * same list, and nothing is signed as removed before it is.
   */
  forget(
    patient: string,
    requestId?: string,
  ): Promise<{ readonly rowIds: readonly string[]; readonly deferred: number }>;
  /** Whether a request was answered, so a re-delivered one is answered once (ADR-17 §4). */
  answered(requestId: string): Promise<boolean>;
  /** Records that a request has been answered. */
  markAnswered(requestId: string): Promise<void>;
}

/**
 * What a bridge's state is made of, as plain data: what the memory store holds and what the file
 * store (`service/file-state.ts`) writes to the bridge's volume after every change.
 */
export interface StateData {
  /** The format version; 1 is the only one. */
  readonly version: 1;
  /** The row ids written for each origin, and the patient they went to. */
  written: Record<string, { readonly rowIds: readonly string[]; readonly patient: string }>;
  /** The ids of the erasure requests answered. */
  answered: string[];
  /** The patient's key for each paired foreign subject. */
  subjects: Record<string, string>;
  /** Pairings made by an assertion, by that assertion's row id, so the patient can revoke them. */
  byAssertion: Record<string, { readonly subject: string; readonly patient: string }>;
  /**
   * The pairing codes on offer, by digest, with their subject and expiry in milliseconds since the
   * epoch.
   */
  offers: Record<
    string,
    { readonly subject: string; readonly expiresAt: number; readonly reusable?: boolean }
  >;
  /** The patient each unpaired subject was last paired with, so their erasure still finds it. */
  former: Record<string, string>;
  /** Erasure requests carried out and not yet answered, by request id: the row ids removed. */
  owed: Record<string, { readonly patient: string; readonly rowIds: readonly string[] }>;
  /** The deferred items, by their inbox key, with their subject when the codec knew it. */
  waiting: Record<string, { readonly item: Received<unknown>; readonly subject?: string }>;
}

/** A new, empty state at version 1. */
export function emptyStateData(): StateData {
  return {
    version: 1,
    written: {},
    answered: [],
    subjects: {},
    byAssertion: {},
    offers: {},
    former: {},
    owed: {},
    waiting: {},
  };
}

/** A bridge state held in memory only and lost when the process ends; what the tests use. */
export function createMemoryState(): BridgeState {
  return stateOver(emptyStateData(), async () => {});
}

/** A bridge state over `data`, calling `saved` after each change has been made to it. */
export function stateOver(data: StateData, saved: (data: StateData) => Promise<void>): BridgeState {
  const changed = () => saved(data);
  return {
    forget: async (patient, requestId) => {
      const rowIds = requestId === undefined ? [] : [...(data.owed[requestId]?.rowIds ?? [])];
      for (const [origin, entry] of Object.entries(data.written)) {
        if (entry.patient !== patient) continue;
        rowIds.push(...entry.rowIds);
        delete data.written[origin];
      }
      const theirs = new Set(
        [...Object.entries(data.subjects), ...Object.entries(data.former)]
          .filter(([, who]) => who === patient)
          .map(([subject]) => subject),
      );
      for (const subject of theirs) {
        delete data.subjects[subject];
        delete data.former[subject];
      }
      for (const [id, made] of Object.entries(data.byAssertion))
        if (made.patient === patient) delete data.byAssertion[id];
      let deferred = 0;
      for (const [key, held] of Object.entries(data.waiting)) {
        if (held.subject !== undefined && theirs.has(held.subject)) {
          delete data.waiting[key];
          deferred += 1;
        }
      }
      if (requestId !== undefined) data.owed[requestId] = { patient, rowIds };
      await changed();
      return { rowIds, deferred };
    },
    answered: async (requestId) => data.answered.includes(requestId),
    markAnswered: async (requestId) => {
      if (!data.answered.includes(requestId)) data.answered.push(requestId);
      delete data.owed[requestId];
      await changed();
    },
    pair: async (subject, patient, assertionId) => {
      data.subjects[subject] = patient;
      delete data.former[subject];
      if (assertionId !== undefined) data.byAssertion[assertionId] = { subject, patient };
      await changed();
    },
    unpairByAssertion: async (assertionId, patient) => {
      const made = data.byAssertion[assertionId];
      if (made === undefined || made.patient !== patient) return false;
      delete data.byAssertion[assertionId];
      // Two assertions may pair the same subject: it stays paired until the last is revoked.
      const paired = Object.values(data.byAssertion).some(
        (other) => other.subject === made.subject && other.patient === patient,
      );
      if (!paired && data.subjects[made.subject] === patient) {
        delete data.subjects[made.subject];
        data.former[made.subject] = patient;
      }
      await changed();
      return true;
    },
    offerPairing: async (subject, digest, expiresAt, reusable = false) => {
      data.offers[digest] = reusable ? { subject, expiresAt, reusable } : { subject, expiresAt };
      await changed();
    },
    openOffers: async (now) =>
      Object.entries(data.offers)
        .filter(([, offer]) => offer.expiresAt >= now)
        .map(([digest, offer]) =>
          offer.reusable === true
            ? { digest, expiresAt: offer.expiresAt, reusable: true }
            : { digest, expiresAt: offer.expiresAt },
        ),
    patients: async () => [...new Set(Object.values(data.subjects))],
    heardFrom: async () => [
      ...new Set([
        ...Object.values(data.subjects),
        ...Object.values(data.former),
        ...Object.values(data.owed).map((owed) => owed.patient),
      ]),
    ],
    subjects: async () => Object.keys(data.subjects),
    claimOffer: async (subject, digest, now) => {
      const offer = data.offers[digest];
      if (offer === undefined || offer.expiresAt < now) return false;
      // An open offer names a protocol and not a subject (`nostr:*`, 2026-10-24): the person's
      // own key is the subject, checked by the bridge's `checkSubject` before it pairs.
      const open = offer.subject.endsWith(':*');
      const fits = open
        ? subject.startsWith(offer.subject.slice(0, -1)) &&
          subject.length > offer.subject.length - 1
        : offer.subject === subject;
      if (!fits) return false;
      if (offer.reusable !== true) {
        delete data.offers[digest];
        await changed();
      }
      return true;
    },
    rowsFor: async (origin) => data.written[origin]?.rowIds,
    remember: async (origin, rowIds, patient) => {
      data.written[origin] = {
        rowIds: [...(data.written[origin]?.rowIds ?? []), ...rowIds],
        patient,
      };
      await changed();
    },
    patientOf: async (subject) => data.subjects[subject],
    deferred: async () => Object.values(data.waiting).map((held) => held.item),
    defer: async (item, _reason, subject) => {
      data.waiting[item.key] = subject === undefined ? { item } : { item, subject };
      await changed();
    },
    undefer: async (key) => {
      delete data.waiting[key];
      await changed();
    },
  };
}
