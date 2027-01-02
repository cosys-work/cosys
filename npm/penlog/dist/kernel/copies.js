/**
 * Opened tiles kept on this device, so that a sealed log is not opened again each time. Each is
 * encrypted under a key of its own, and the key is in the vault with those of the records. They are made
 * from the log and can be thrown away. They are not part of it, and are never sent.
 *
 * A copy holds what its records say, so it has to go when one of them is redacted or moved. Its key is
 * destroyed in the same step as the record's, and a copy without that record is made at the next read.
 *
 * | key | holds |
 * | --- | --- |
 * | `k/<tile>/<shape>/<state>` | that a copy may have been made of a tile, in that state of its records, and what it leans on |
 * | `i/<tile>` | which records the tile may hold (`filter.ts`) |
 * | `c/<hash of the key>` | the copy, encrypted |
 * | `f/<hash of the key>` | which values and entities it may hold, encrypted |
 * | `n/<hash of the key>/<kind>/<n>` | what a reader noted of it, encrypted (`notes.ts`) |
 *
 * @module
 */
import { KEY_BYTES, NONCE_BYTES, randomKey, randomNonce, seal, sha256Hex, tryOpen, } from '@cosys/crypto';
import { Cache } from './cache.js';
import { filterOf, mayMatch } from './filter.js';
import { Notebook } from './notes.js';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const NOTHING = new Uint8Array(0);
/** Parts of bytes in one, each led by its length. */
export function joined(parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + 4 + p.length, 0));
    const view = new DataView(out.buffer);
    let at = 0;
    for (const p of parts) {
        view.setUint32(at, p.length, true);
        out.set(p, at + 4);
        at += 4 + p.length;
    }
    return out;
}
export function split(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out = [];
    for (let at = 0; at < bytes.length;) {
        const from = at + 4;
        at = from + view.getUint32(at, true);
        out.push(bytes.subarray(from, at));
    }
    return out;
}
const about = (key, letter) => encoder.encode(`penlog-copy/1 ${letter} ${sha256Hex(key)}`);
const closed = (key, letter, plain) => {
    const nonce = randomNonce();
    const sealed = seal(key, nonce, plain, about(key, letter));
    const out = new Uint8Array(nonce.length + sealed.length);
    out.set(nonce);
    out.set(sealed, nonce.length);
    return out;
};
const opened = (key, letter, bytes) => tryOpen(key, bytes.subarray(0, NONCE_BYTES), bytes.subarray(NONCE_BYTES), about(key, letter));
/** How the notes of a copy are kept: closed with its key, so that they go when it does. */
export const lockOf = (key) => ({
    name: `n/${sha256Hex(key)}`,
    close: (plain, name) => closed(key, name, plain),
    open: (bytes, name) => opened(key, name, bytes),
});
const idClue = (id) => ({ path: 'id', value: id, item: false });
const entityClue = (entity) => ({ path: 'entity', value: entity, item: false });
export class Copies {
    engine;
    vault;
    /** The names of the copies of each tile, `<shape>/<state>`, as far as this program knows. */
    known;
    contents;
    notebook;
    constructor(engine, vault, memory) {
        this.engine = engine;
        this.vault = vault;
        this.contents = new Cache(memory);
        this.notebook = new Notebook(engine, 4 * memory);
    }
    names() {
        this.known ??= this.engine.range('k/').then((all) => {
            const out = new Map();
            for (const [k, v] of all) {
                const [, tile = '', shape, state] = k.split('/');
                const leans = v.length > 0 ? JSON.parse(decoder.decode(v)) : undefined;
                out.set(tile, (out.get(tile) ?? new Map()).set(`${shape}/${state}`, leans));
            }
            return out;
        });
        this.known.catch(() => (this.known = undefined));
        return this.known;
    }
    /** The keys of these tiles' copies, for those that have one in this shape. */
    async keys(tiles, shape) {
        const names = await this.names();
        const asked = tiles.flatMap((tile) => [...(names.get(tile) ?? [])]
            .filter(([n]) => n.startsWith(`${shape}/`))
            .map(([n]) => [tile, `copy ${tile}/${n}`]));
        if (asked.length === 0)
            return new Map();
        const held = await this.vault.get(asked.map(([, name]) => name));
        return new Map(asked.flatMap(([tile, name]) => {
            const key = held.get(name);
            return key?.length === KEY_BYTES ? [[tile, key]] : [];
        }));
    }
    /** The tiles, of those whose keys these are, that cannot hold what is sought. */
    async without(keys, sought) {
        const { clues = [], entities } = sought;
        const out = new Set();
        if (clues.length === 0 && !entities)
            return out;
        const found = [...keys].map(([tile, key]) => ({ tile, key, name: sha256Hex(key) }));
        const away = found.filter(({ name }) => !this.contents.get(name));
        const read = await this.engine.read(away.map(({ name }) => `f/${name}`));
        const now = new Map();
        away.forEach(({ key, name }, i) => {
            const bytes = read[i] && opened(key, 'f', read[i]);
            if (!bytes)
                return;
            const [values = NOTHING, those = NOTHING, whole = NOTHING] = split(bytes);
            const contents = { values, entities: those, whole: whole[0] === 1 };
            now.set(name, contents);
            this.contents.set(name, contents, bytes.length);
        });
        for (const { tile, name } of found) {
            const c = now.get(name) ?? this.contents.get(name);
            if (c?.whole &&
                (!mayMatch(c.values, clues) ||
                    (entities && !entities.some((e) => mayMatch(c.entities, [entityClue(e)])))))
                out.add(tile);
        }
        return out;
    }
    async read(keys) {
        const all = [...keys];
        const read = await this.engine.read(all.map(([, key]) => `c/${sha256Hex(key)}`));
        return new Map(all.flatMap(([tile, key], i) => {
            const plain = read[i] && opened(key, 'c', read[i]);
            if (!plain)
                return [];
            const [rows = NOTHING, bytes = NOTHING] = split(plain);
            const said = JSON.parse(decoder.decode(rows));
            return [[tile, { bytes, ...('redacted' in said ? said : { redacted: said }) }]];
        }));
    }
    /**
     * Keeps a copy. Its name is written before its key is, so that a key never stands under a name that
     * `stale` does not find. Gives that name.
     */
    async keep(tile, name, ids, copy, records) {
        const names = await this.names();
        const { bytes, redacted, leans } = copy;
        if (!names.get(tile)?.has(name)) {
            const [noted] = await this.engine.read([`i/${tile}`]);
            await this.engine.write([
                [`k/${tile}/${name}`, leans ? encoder.encode(JSON.stringify(leans)) : NOTHING],
                ...(noted
                    ? []
                    : [
                        [
                            `i/${tile}`,
                            filterOf([...ids, ...(leans?.from ?? [])].map((id) => ({ id }))),
                        ],
                    ]),
            ]);
            names.set(tile, (names.get(tile) ?? new Map()).set(name, leans));
        }
        const vaulted = `copy ${tile}/${name}`;
        await this.vault.put(new Map([[vaulted, randomKey()]]));
        // One that was there already stays, so what counts is the one held.
        const key = (await this.vault.get([vaulted])).get(vaulted);
        if (!key)
            return;
        const at = sha256Hex(key);
        if ((await this.engine.read([`c/${at}`]))[0])
            return;
        const all = [...records];
        const parts = [
            filterOf(all.map((r) => r.body)),
            filterOf(all.map((r) => ({ entity: r.entity }))),
            new Uint8Array([redacted.length === 0 ? 1 : 0]),
        ];
        const rows = encoder.encode(JSON.stringify(leans ? { redacted, leans } : redacted));
        await this.engine.write([
            [`c/${at}`, closed(key, 'c', joined([rows, bytes]))],
            [`f/${at}`, closed(key, 'f', joined(parts))],
        ]);
    }
    /** The tiles with copies that may hold one of these records, and what those copies are called and lean on. */
    async holding(ids) {
        const out = new Map();
        if (ids.size === 0)
            return out;
        // Another program may have made some since.
        this.known = undefined;
        const names = await this.names();
        if (names.size === 0)
            return out;
        const tiles = [...names.keys()];
        const filters = await this.engine.read(tiles.map((t) => `i/${t}`));
        const clues = [...ids].map(idClue);
        tiles.forEach((tile, i) => {
            const filter = filters[i];
            if (!filter || clues.some((c) => mayMatch(filter, [c])))
                out.set(tile, names.get(tile));
        });
        return out;
    }
    /** Destroys the keys of these copies. What is left of them opens for nobody. */
    async destroy(tile, names) {
        await this.vault.destroy(names.map((n) => `copy ${tile}/${n}`));
    }
    forget() {
        this.contents.drop(() => true);
        this.notebook.forget();
    }
}
