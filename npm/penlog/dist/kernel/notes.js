/**
 * What a reader works out of a tile and wants again, such as a sketch of its vectors, so that a concept larger than
 * memory is searched without its tiles. Notes are made of one tile alone, which never changes, so they never go stale. The
 * log keeps them beside the tile, and a sealed one keeps them encrypted beside its opened copy, whose key they go with.
 *
 * @module
 */
import { PenError } from '@cosys/meta';
import { Cache } from './cache.js';
/** Notes read from an engine at once. */
const AT_ONCE = 64;
/** Keeps notes in an engine, and the first ones at hand. */
export class Notebook {
    engine;
    firsts;
    constructor(engine, memory) {
        this.engine = engine;
        this.firsts = new Cache(memory);
    }
    nameOf(lock, kind, at) {
        return `${lock.name}/${encodeURIComponent(kind)}/${at}`;
    }
    /** The first note of each, or `null` where there is none. */
    async first(locks, kind) {
        const out = locks.map((lock) => this.firsts.get(this.nameOf(lock, kind, 0)) ?? null);
        const away = locks.flatMap((_, i) => (out[i] ? [] : [i]));
        for (let i = 0; i < away.length; i += AT_ONCE) {
            const some = away.slice(i, i + AT_ONCE);
            const found = await this.read(some.map((at) => [locks[at], 0]), kind);
            some.forEach((at, j) => {
                const note = found[j];
                if (!note)
                    return;
                out[at] = note;
                this.firsts.set(this.nameOf(locks[at], kind, 0), note, note.length);
            });
        }
        return out;
    }
    async read(asked, kind) {
        const names = asked.map(([lock, at]) => this.nameOf(lock, kind, at));
        const found = await this.engine.read(names);
        return found.map((bytes, i) => {
            const [lock] = asked[i];
            return bytes && lock.open(bytes, names[i]);
        });
    }
    /** Writes all the notes of a tile, or none. */
    async write(lock, kind, notes) {
        const entries = notes.map((note, at) => {
            const name = this.nameOf(lock, kind, at);
            return [name, lock.close(note, name)];
        });
        await this.engine.write(entries).catch(async (e) => {
            // Another program was first, and made the same.
            if (!(e instanceof PenError) || !(await this.engine.read([this.nameOf(lock, kind, 0)]))[0])
                throw e;
        });
    }
    forget() {
        this.firsts.drop(() => true);
    }
}
/** In the clear, as a plain log keeps its tiles. */
export const plainLock = (tile) => ({
    name: `w/${tile}`,
    close: (plain) => plain,
    open: (bytes) => bytes,
});
