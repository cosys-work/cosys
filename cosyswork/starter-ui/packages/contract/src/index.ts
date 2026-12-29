/**
 * What the app needs from the machine it runs on. Everything else in the app is the same on a computer
 * and a phone. This package imports nothing, so any side can depend on it.
 */

/** A row as `@cosys/peer` carries it: written once, signed by its author, and never changed. */
export interface Row {
  readonly id: string;
  readonly kind: string;
  readonly occurredAt: string;
  readonly recordedAt: string;
  /** The author's public key, in hex. */
  readonly deviceId: string;
  readonly source: 'manual';
  /** The row this one replaces. */
  readonly supersedesId: string | null;
  /** The row this one takes back. */
  readonly targetId: string | null;
  readonly payload: string;
}

export interface Host {
  readonly name: string;
  /** This device's secret key in hex, or null the first time. Keep it in the system's keychain. */
  readSeed(): Promise<string | null>;
  /** Keeps a new key. Fails if there is one already, because losing a key loses the person's identity. */
  keepSeed(seed: string): Promise<void>;
  /** Every row held, in the order of their ids. */
  readRows(): Promise<readonly Row[]>;
  /** Adds rows, all or none. One whose id is already held stays as it is. */
  addRows(rows: readonly Row[]): Promise<void>;
}
