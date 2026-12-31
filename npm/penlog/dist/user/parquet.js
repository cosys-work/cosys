/**
 * Tiles as Parquet files, for everything that already reads them: DataFusion, DuckDB, pandas, or an
 * Arrow Flight server over the folder. One tile becomes one file, named by the tile and the columns,
 * so writing a folder again adds files and changes none.
 *
 * The writer is small on purpose: one row group, plain values, no compression.
 *
 * @module
 */
import { bytesToHex, sha256Bytes } from '@cosys/crypto';
import { canonicalJson } from '@cosys/prismql';
import { rowsOf } from './views.js';
/** Thrift's compact protocol, as far as a Parquet footer needs it. */
class Thrift {
    out = [];
    last = 0;
    varint(n) {
        while (n > 127) {
            this.out.push((n % 128) + 128);
            n = Math.floor(n / 128);
        }
        this.out.push(n);
    }
    head(no, type) {
        this.out.push(((no - this.last) << 4) | type);
        this.last = no;
        return this;
    }
    int(no, n, type = 5) {
        this.head(no, type).varint(n * 2);
        return this;
    }
    long(no, n) {
        return this.int(no, n, 6);
    }
    text(no, s) {
        this.head(no, 8).raw(s);
        return this;
    }
    raw(s) {
        const bytes = new TextEncoder().encode(s);
        this.varint(bytes.length);
        for (const b of bytes)
            this.out.push(b);
    }
    struct(no, write) {
        this.head(no, 12).nested(write);
        return this;
    }
    nested(write) {
        const inner = new Thrift();
        write(inner);
        for (const b of inner.out)
            this.out.push(b);
        this.out.push(0);
    }
    many(no, type, n) {
        this.head(no, 9);
        if (n < 15)
            this.out.push((n << 4) | type);
        else {
            this.out.push(0xf0 | type);
            this.varint(n);
        }
    }
    structs(no, xs, write) {
        this.many(no, 12, xs.length);
        for (const x of xs)
            this.nested((t) => write(t, x));
        return this;
    }
    ints(no, xs) {
        this.many(no, 5, xs.length);
        for (const x of xs)
            this.varint(x * 2);
        return this;
    }
    texts(no, xs) {
        this.many(no, 8, xs.length);
        for (const x of xs)
            this.raw(x);
        return this;
    }
}
const TYPES = { bool: 0, int: 2, real: 5, text: 6 };
const PLAIN = 0;
const RLE = 3;
/** Whether each row has a value, in the packed form Parquet reads: groups of eight, one bit each. */
function presence(cells) {
    const groups = Math.ceil(cells.length / 8);
    const head = [];
    let n = groups * 2 + 1;
    while (n > 127) {
        head.push((n % 128) + 128);
        n = Math.floor(n / 128);
    }
    head.push(n);
    const out = new Uint8Array(4 + head.length + groups);
    new DataView(out.buffer).setUint32(0, head.length + groups, true);
    out.set(head, 4);
    cells.forEach((c, i) => {
        if (c !== null)
            out[4 + head.length + (i >> 3)] |= 1 << (i & 7);
    });
    return out;
}
function values(type, cells) {
    const held = cells.filter((c) => c !== null);
    if (type === 'bool') {
        const out = new Uint8Array(Math.ceil(held.length / 8));
        held.forEach((c, i) => {
            if (c === true)
                out[i >> 3] |= 1 << (i & 7);
        });
        return out;
    }
    if (type === 'real') {
        const out = new DataView(new ArrayBuffer(held.length * 8));
        held.forEach((c, i) => out.setFloat64(i * 8, c, true));
        return new Uint8Array(out.buffer);
    }
    if (type === 'int') {
        const out = new DataView(new ArrayBuffer(held.length * 8));
        held.forEach((c, i) => out.setBigInt64(i * 8, BigInt(c), true));
        return new Uint8Array(out.buffer);
    }
    const encoder = new TextEncoder();
    const texts = held.map((c) => encoder.encode(c));
    const out = new Uint8Array(texts.reduce((n, t) => n + 4 + t.length, 0));
    const view = new DataView(out.buffer);
    let at = 0;
    for (const t of texts) {
        view.setUint32(at, t.length, true);
        out.set(t, at + 4);
        at += 4 + t.length;
    }
    return out;
}
const MAGIC = new TextEncoder().encode('PAR1');
/**
 * Rows as the bytes of one Parquet file, not compressed. A cell is taken to be of its column's type and is
 * not checked. `null` is written as a missing value.
 */
export function parquetOf(columns, rows) {
    const chunks = [MAGIC];
    let offset = MAGIC.length;
    const placed = columns.map(([name, type], i) => {
        const cells = rows.map((r) => r[i] ?? null);
        const [levels, data] = [presence(cells), values(type, cells)];
        const length = levels.length + data.length;
        const head = new Thrift()
            .int(1, 0)
            .int(2, length)
            .int(3, length)
            .struct(5, (t) => t.int(1, rows.length).int(2, PLAIN).int(3, RLE).int(4, RLE));
        const header = Uint8Array.from([...head.out, 0]);
        chunks.push(header, levels, data);
        const at = offset;
        const size = header.length + length;
        offset += size;
        return { name, type, at, size };
    });
    const total = offset - MAGIC.length;
    const footer = new Thrift()
        .int(1, 1)
        .structs(2, [null, ...columns], (t, c) => {
        if (c === null)
            t.text(4, 'schema').int(5, columns.length);
        else {
            t.int(1, TYPES[c[1]]).int(3, 1).text(4, c[0]);
            if (c[1] === 'text')
                t.int(6, 0).struct(10, (u) => u.struct(1, () => undefined));
        }
    })
        .long(3, rows.length)
        .structs(4, [null], (t) => t
        .structs(1, placed, (u, c) => u
        .long(2, c.at)
        .struct(3, (v) => v
        .int(1, TYPES[c.type])
        .ints(2, [PLAIN, RLE])
        .texts(3, [c.name])
        .int(4, 0)
        .long(5, rows.length)
        .long(6, c.size)
        .long(7, c.size)
        .long(9, c.at)))
        .long(2, total)
        .long(3, rows.length));
    const tail = Uint8Array.from([...footer.out, 0]);
    const size = new Uint8Array(4);
    new DataView(size.buffer).setUint32(0, tail.length, true);
    chunks.push(tail, size, MAGIC);
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const c of chunks) {
        out.set(c, at);
        at += c.length;
    }
    return out;
}
/**
 * A table's tiles as files, those not in `have`. A folder that keeps them all reads a record once
 * for each file it is in, so write a folder that others count from after a cut, into a new folder.
 */
export async function parquetFiles(log, table, have = new Set()) {
    const columns = Object.entries(table.columns);
    const shape = bytesToHex(sha256Bytes(new TextEncoder().encode(canonicalJson(columns)))).slice(0, 8);
    return (await log.parts([table.concept])).flatMap((part) => {
        const name = `${part.tile.id}-${shape}.parquet`;
        if (have.has(name))
            return [];
        const rows = rowsOf(part, columns.map(([, c]) => c));
        return [
            {
                name,
                bytes: parquetOf(columns.map(([n, c]) => [n, c.type]), rows),
            },
        ];
    });
}
