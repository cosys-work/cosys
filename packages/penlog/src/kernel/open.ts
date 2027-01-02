/**
 * `PenLog`, the one class to open a log with. It is `@cosys/meta`'s own, which holds records in memory;
 * loading this package gives its `open` a place to keep them. What is given says which kind of log it is: with
 * a vault every record is encrypted and signed, and without one it is open. What the engine
 * holds already has to agree, so a vault that was forgotten is an error and never an open log.
 *
 * @module
 */

import { PenError, PenLog as InMemory, type OpenOptions } from '@cosys/meta';

import { memoryEngine, type Engine } from './engine.ts';
import { Log, type LogOptions } from './log.ts';
import { isSealed, SealedLog, type SealedLogOptions } from './sealed.ts';
import { decodeTile } from './tile.ts';

/** A log whose records are open. */
export interface PlainOptions extends LogOptions {
  /** `null` to hold a sealed log's records without its keys, as a relay does. They stay closed, so it takes no `content`. */
  readonly vault?: null;
}

/**
 * How `PenLog.open` chooses the log to give: a vault makes it a `SealedLog`, and no vault makes it a `Log`.
 * It throws a `PenError` when the engine already holds the other kind, but for a sealed log opened with
 * `vault: null` to hold it unread.
 */
export interface OpensPenLog {
  /** With a vault: every record is encrypted under a key of its own and signed, and can be redacted. */
  open(options: SealedLogOptions): Promise<SealedLog>;
  /** Without a vault: records are kept as they are given. */
  open(options: PlainOptions): Promise<Log>;
}

/** What only a sealed log can use. */
const SEALED_ONLY = ['signer', 'copies', 'member', 'nativeCheck', 'diffs', 'stolen'];

/** Which kind of records the engine holds, by the first of them that tells; `null` when none does. */
async function kindIn(engine: Engine): Promise<'sealed' | 'plain' | null> {
  const json = (bytes: Uint8Array) =>
    JSON.parse(new TextDecoder().decode(bytes)) as { readonly tiles?: readonly string[] };
  for (let n = 1; ; n++) {
    const [write] = await engine.read([`n/${n}`]);
    if (!write) return null;
    for (const id of json(write).tiles ?? []) {
      const [bytes] = await engine.read([`t/${encodeURIComponent(id)}`]);
      const said = bytes ? isSealed(decodeTile(bytes, id)) : null;
      if (said !== null) return said ? 'sealed' : 'plain';
    }
  }
}

async function open(
  given: OpenOptions & Partial<Omit<SealedLogOptions, 'vault'>>,
): Promise<Log | SealedLog> {
  const engine = given.engine ?? memoryEngine();
  const held = await kindIn(engine);
  if (given.vault) {
    if (typeof given.content !== 'function')
      throw new PenError(
        'a sealed log needs `content`, or `...kindsOf(kinds)`, to read what is in a record',
      );
    if (held === 'plain')
      throw new PenError('this engine holds a log that is not sealed: open it without a vault');
    return SealedLog.open({ ...given, engine } as SealedLogOptions);
  }
  const stray = SEALED_ONLY.filter(
    (k) => (given as object as Record<string, unknown>)[k] !== undefined,
  );
  if (stray.length > 0) throw new PenError(`${stray.join(' and ')} need a vault`);
  if (held === 'sealed' && given.vault !== null)
    throw new PenError(
      'this engine holds a sealed log: give its vault, or `vault: null` to hold it without reading it',
    );
  if (given.vault === null && given.content)
    throw new PenError(
      'a log held without its keys cannot read what is in a record: leave `content` out',
    );
  return new Log({ ...given, engine } as LogOptions);
}

// `PenLog.open` in `@cosys/meta` looks here, so that neither package depends on being loaded first.
Object.defineProperty(globalThis, Symbol.for('@cosys/penlog'), { value: open, configurable: true });

/**
 * The class to open a log with. It is the `PenLog` of `@cosys/meta`, whose own records stay in memory, and
 * importing this package gives its `open` an engine to keep them in.
 */
export const PenLog: Omit<typeof InMemory, 'open' | 'prototype'> & OpensPenLog = InMemory as never;
// eslint-disable-next-line @typescript-eslint/no-redeclare -- one name for the class and its type
export type PenLog<B = unknown> = InMemory<B>;
