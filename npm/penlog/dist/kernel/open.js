/**
 * `PenLog`, the one class to open a log with. It is `@cosys/meta`'s own, which holds records in memory;
 * loading this package gives its `open` a place to keep them. What is given says which kind of log it is: with
 * a vault every record is encrypted and signed, and without one it is open. What the engine
 * holds already has to agree, so a vault that was forgotten is an error and never an open log.
 *
 * @module
 */
import { PenError, PenLog as InMemory } from '@cosys/meta';
import { memoryEngine } from './engine.js';
import { Log } from './log.js';
import { isSealed, SealedLog } from './sealed.js';
import { decodeTile } from './tile.js';
/** What only a sealed log can use. */
const SEALED_ONLY = ['signer', 'copies', 'member', 'nativeCheck', 'diffs', 'stolen'];
/** Which kind of records the engine holds, by the first of them that tells; `null` when none does. */
async function kindIn(engine) {
    const json = (bytes) => JSON.parse(new TextDecoder().decode(bytes));
    for (let n = 1;; n++) {
        const [write] = await engine.read([`n/${n}`]);
        if (!write)
            return null;
        for (const id of json(write).tiles ?? []) {
            const [bytes] = await engine.read([`t/${encodeURIComponent(id)}`]);
            const said = bytes ? isSealed(decodeTile(bytes, id)) : null;
            if (said !== null)
                return said ? 'sealed' : 'plain';
        }
    }
}
async function open(given) {
    const engine = given.engine ?? memoryEngine();
    const held = await kindIn(engine);
    if (given.vault) {
        if (typeof given.content !== 'function')
            throw new PenError('a sealed log needs `content`, or `...kindsOf(kinds)`, to read what is in a record');
        if (held === 'plain')
            throw new PenError('this engine holds a log that is not sealed: open it without a vault');
        return SealedLog.open({ ...given, engine });
    }
    const stray = SEALED_ONLY.filter((k) => given[k] !== undefined);
    if (stray.length > 0)
        throw new PenError(`${stray.join(' and ')} need a vault`);
    if (held === 'sealed' && given.vault !== null)
        throw new PenError('this engine holds a sealed log: give its vault, or `vault: null` to hold it without reading it');
    if (given.vault === null && given.content)
        throw new PenError('a log held without its keys cannot read what is in a record: leave `content` out');
    return new Log({ ...given, engine });
}
// `PenLog.open` in `@cosys/meta` looks here, so that neither package depends on being loaded first.
Object.defineProperty(globalThis, Symbol.for('@cosys/penlog'), { value: open, configurable: true });
/**
 * The class to open a log with. It is the `PenLog` of `@cosys/meta`, whose own records stay in memory, and
 * importing this package gives its `open` an engine to keep them in.
 */
export const PenLog = InMemory;
