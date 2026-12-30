/**
 * An engine under the log that leaves only ciphertext on the disk, in the layout
 * of the crate `cosys-penlog`; `vectors/disk.json` holds the two to it. A reader of the log may see a
 * record's concept, author, stamp and refs. Someone who took the disk, or runs the server, is no reader.
 *
 * Each entry is kept under hashes in place of its key, and its real key is sealed beside its value. What
 * still shows is how many entries there are, their sizes in steps of 64 bytes, and which keys begin alike.
 *
 * @module
 */
import { bytesToHex, hmacSha256, KEY_BYTES, NONCE_BYTES, randomNonce, seal, tryOpen, } from '@cosys/crypto';
import { PenError } from '@cosys/meta';
const BLOCK = 64;
const NAME_BYTES = 16;
/** Kept under its own name, which no hash can be, so that a wrong key is found out at once. */
const PROOF = 'proof';
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
/** Each part led by its length in four bytes, then zeros up to a whole block. */
function pack(parts) {
    const size = parts.reduce((n, p) => n + 4 + p.length, 0);
    const out = new Uint8Array(Math.ceil(size / BLOCK) * BLOCK);
    const view = new DataView(out.buffer);
    let at = 0;
    for (const part of parts) {
        view.setUint32(at, part.length, true);
        out.set(part, at + 4);
        at += 4 + part.length;
    }
    return out;
}
function unpack(plain) {
    const view = new DataView(plain.buffer, plain.byteOffset, plain.byteLength);
    let at = 0;
    const part = () => {
        const from = at + 4;
        at = from + view.getUint32(at, true);
        return plain.slice(from, at);
    };
    return [decoder.decode(part()), part()];
}
/**
 * Any engine, with all it holds encrypted under one key of 32 bytes. A store that is new takes the key
 * given, and one that is not refuses any key but its own. The key belongs in the system's keystore: without
 * it nothing in the store can be read again.
 */
export async function encryptedEngine(options) {
    const { under, key: storeKey } = options;
    if (storeKey.length !== KEY_BYTES)
        throw new PenError(`a store's key has ${KEY_BYTES} bytes`);
    const names = hmacSha256(storeKey, encoder.encode('penlog-disk/1 names'));
    const values = hmacSha256(storeKey, encoder.encode('penlog-disk/1 values'));
    /**
     * Each part of the key as a hash of the key up to its end. So a prefix of whole parts is a prefix of
     * the hashes, and one id under two different beginnings does not show as the same id.
     */
    const nameOf = (key) => {
        const bytes = encoder.encode(key);
        const hash = (end) => bytesToHex(hmacSha256(names, bytes.subarray(0, end)).subarray(0, NAME_BYTES));
        const parts = [];
        bytes.forEach((b, at) => {
            if (b === 0x2f)
                parts.push(hash(at));
        });
        return [...parts, hash(bytes.length)].join('/');
    };
    const sealAs = (name, key, value) => {
        const nonce = randomNonce();
        // The name is bound in, so an entry moved to another place does not open there.
        const sealed = seal(values, nonce, pack([encoder.encode(key), value]), encoder.encode(name));
        const out = new Uint8Array(nonce.length + sealed.length);
        out.set(nonce);
        out.set(sealed, nonce.length);
        return [name, out];
    };
    const unseal = (name, bytes) => {
        const plain = tryOpen(values, bytes.subarray(0, NONCE_BYTES), bytes.subarray(NONCE_BYTES), encoder.encode(name));
        if (!plain)
            throw new PenError('the store does not open with this key, or it is damaged');
        return unpack(plain);
    };
    const proven = async () => {
        const [proof] = await under.read([PROOF]);
        if (proof)
            unseal(PROOF, proof);
        return Boolean(proof);
    };
    if (!(await proven())) {
        try {
            await under.write([sealAs(PROOF, '', new Uint8Array(0))]);
        }
        catch (e) {
            // Another program opened the new store first, and then its key is the store's.
            if (!(e instanceof PenError) || !(await proven()))
                throw e;
        }
    }
    const read = async (keys) => {
        const at = keys.map(nameOf);
        const found = await under.read(at);
        return found.map((v, i) => v && unseal(at[i], v)[1]);
    };
    return {
        read,
        /** Hashes are found by whole parts, so a prefix that ends within one reads all of the part before it. */
        range: async (prefix) => {
            const end = prefix.lastIndexOf('/');
            const found = await under.range(end < 0 ? '' : `${nameOf(prefix.slice(0, end))}/`);
            return found
                .filter(([name]) => name !== PROOF)
                .map(([name, bytes]) => unseal(name, bytes))
                .filter(([key]) => key.startsWith(prefix))
                .sort(([a], [b]) => (a < b ? -1 : 1));
        },
        share: async (kind, digits) => (await under.range(`${nameOf(kind)}/${digits}`)).map(([name, bytes]) => unseal(name, bytes)),
        write: async (entries) => {
            try {
                await under.write(entries.map(([key, value]) => sealAs(nameOf(key), key, value)));
            }
            catch (e) {
                if (!(e instanceof PenError))
                    throw e;
                // The engine below names a hash. Say which key it was.
                const taken = (await read(entries.map(([key]) => key))).findIndex((v) => v !== null);
                throw taken < 0 ? e : new PenError(`${entries[taken]?.[0]} is already written`);
            }
        },
    };
}
