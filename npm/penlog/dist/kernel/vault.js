/**
 * Where the keys of sealed records are kept: the one place in PenLog that forgets. It is a store of
 * its own, never a table of the log, because the log's file refuses a delete and its tiles travel.
 *
 * @module
 */
import { bytesToHex, hmacSha256, KEY_BYTES, NONCE_BYTES, randomNonce, seal, tryOpen, } from '@cosys/crypto';
import { PenError } from '@cosys/meta';
/**
 * A vault in memory, for tests. When the program ends the keys are gone, and nobody can read those records
 * again unless their keys are held elsewhere.
 */
export function memoryVault() {
    const held = new Map();
    return {
        put: async (keys) => {
            for (const [id, key] of keys)
                if (!held.has(id))
                    held.set(id, key.slice());
        },
        get: async (ids) => new Map(ids.flatMap((id) => {
            const key = held.get(id);
            return key ? [[id, key.slice()]] : [];
        })),
        destroy: async (ids) => {
            for (const id of ids) {
                held.get(id)?.fill(0);
                held.delete(id);
            }
        },
    };
}
/** Run on every connection to the vault's file, not once: `secure_delete` belongs to the connection. */
export const vaultSql = () => [
    'pragma journal_mode = wal',
    'pragma synchronous = full',
    'pragma secure_delete = on',
    'create table if not exists vault (id text primary key not null, key blob not null) without rowid',
];
const BATCH = 400;
/**
 * SQLite, in a file apart from the log and opened with SQLCipher. A destroyed key is overwritten in
 * the file and the write-ahead log is emptied. A disk or a backup may still hold old blocks, which is
 * why the file itself has to be encrypted and left out of backups that keep old versions.
 */
export function sqlVault(options) {
    const { run } = options;
    let last = Promise.resolve();
    const inTurn = (work) => {
        const mine = last.then(work, work);
        last = mine.catch(() => undefined);
        return mine;
    };
    const each = async (ids, text) => {
        const out = [];
        for (let i = 0; i < ids.length; i += BATCH) {
            const some = ids.slice(i, i + BATCH);
            out.push(...(await run(text(some.map(() => '?').join(', ')), some)));
        }
        return out;
    };
    return {
        put: (keys) => inTurn(async () => {
            const all = [...keys];
            if (all.length === 0)
                return;
            await run('begin immediate', []);
            try {
                for (let i = 0; i < all.length; i += BATCH) {
                    const some = all.slice(i, i + BATCH);
                    await run(`insert or ignore into vault (id, key) values ${some.map(() => '(?, ?)').join(', ')}`, some.flat());
                }
                await run('commit', []);
            }
            catch (e) {
                await run('rollback', []).catch(() => undefined);
                throw e;
            }
        }),
        get: (ids) => inTurn(async () => {
            const rows = await each([...new Set(ids)], (marks) => `select id, key from vault where id in (${marks})`);
            return new Map(rows.map((r) => {
                const key = r['key'];
                return [
                    r['id'],
                    key instanceof Uint8Array ? key.slice() : new Uint8Array(key),
                ];
            }));
        }),
        destroy: (ids) => inTurn(async () => {
            await each([...new Set(ids)], (marks) => `delete from vault where id in (${marks})`);
            const [r] = await run('pragma wal_checkpoint(truncate)', []);
            if (r && Number(r['busy']) !== 0)
                throw new Error('the keys are deleted, but another reader of the vault holds its old pages; settle again');
        }),
    };
}
/**
 * Any vault, with its keys and their names encrypted under one key, for a store that cannot encrypt its own file. A key
 * that is destroyed is gone from it as from the vault below.
 */
export function encryptedVault(options) {
    const { under, key: storeKey } = options;
    if (storeKey.length !== KEY_BYTES)
        throw new PenError(`a vault's key has ${KEY_BYTES} bytes`);
    const encoder = new TextEncoder();
    const names = hmacSha256(storeKey, encoder.encode('penlog-vault/1 names'));
    const values = hmacSha256(storeKey, encoder.encode('penlog-vault/1 values'));
    const nameOf = (id) => bytesToHex(hmacSha256(names, encoder.encode(id)));
    return {
        put: (keys) => under.put(new Map([...keys].map(([id, key]) => {
            const nonce = randomNonce();
            const sealed = seal(values, nonce, key, encoder.encode(id));
            return [nameOf(id), Uint8Array.of(...nonce, ...sealed)];
        }))),
        get: async (ids) => {
            const byName = new Map(ids.map((id) => [nameOf(id), id]));
            const out = new Map();
            for (const [name, bytes] of await under.get([...byName.keys()])) {
                const id = byName.get(name);
                const nonce = bytes.subarray(0, NONCE_BYTES);
                const key = tryOpen(values, nonce, bytes.subarray(NONCE_BYTES), encoder.encode(id));
                if (!key)
                    throw new PenError('the vault was written with another key, or was changed');
                out.set(id, key);
            }
            return out;
        },
        destroy: (ids) => under.destroy(ids.map(nameOf)),
    };
}
