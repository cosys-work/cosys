/**
 * The module host (ADR-21 §7 as lifted 2026-10-24; PLAN M22-2): where a plugin's WebAssembly is
 * checked, compiled and run. It runs in the app's DOM page, a web engine in its own process, and
 * in Node for the tests; it needs nothing but `WebAssembly`, `TextEncoder` and `@cosys/crypto`'s
 * SHA-256.
 *
 * ## A module is refused before it runs unless
 *
 * 1. its bytes are the size and SHA-256 its manifest pins, whoever handed them over;
 * 2. it is valid WebAssembly;
 * 3. **every import it declares is a `cosys` function its manifest grants** (`manifest.ts`). A
 *    module asking for WASI, a clock, a table, a memory of ours or a function nobody granted is
 *    refused whole, rather than given a stub that fails later;
 * 4. it exports the three things the ABI calls.
 *
 * ## One event, one fresh instance
 *
 * Each `call` instantiates the compiled module anew, writes the event into its memory, calls
 * `cosys_handle`, and throws the instance away. **A plugin keeps nothing between events**: what it
 * knows is the event and the projections it reads during it. That also bounds a fault: a trap, an
 * out-of-bounds pointer, a second view, an output over `OUTPUT_MAX` or a memory grown past
 * `memoryMax` ends that call with no output, and the next call starts clean.
 *
 * A loop that never returns holds the page's thread, not the app's: the page is its own process,
 * and the app treats a call that has not answered as no output (`apps/tapp`, the plugin page).
 *
 * ## A renderer is handed one file
 *
 * A plugin granted `render` reads the file the patient opened through `file` and `file_into`, and
 * only when the file's format is one its manifest declares; otherwise `file` answers -1, as a
 * projection it was not given does. It is the only input that is bytes rather than JSON, because
 * a sound or a PDF is the thing being rendered.
 *
 * ## What comes out is untrusted
 *
 * A view, a suggestion and a rendering are returned as parsed JSON, nothing more. The vocabulary's own schema
 * decides whether either is drawn (`conversations.ts`); an output that fails it is dropped
 * silently, as an AI output that fails its schema is (AGENTS.md rule 7).
 *
 * @module
 */
import { sha256Hex } from '@cosys/crypto/hash';
import { grantedImports, HOST_MODULE, manifestSchema, MODULE_MAX, REQUIRED_EXPORTS, } from './manifest.js';
/** The most bytes one view or suggestion may be. */
export const OUTPUT_MAX = 256 * 1024;
/** The most bytes one rendering may be: a document's text is longer than a view. */
export const RENDER_MAX = 1024 * 1024;
/** The largest file a renderer is handed. */
export const FILE_MAX = 32 * 1024 * 1024;
/** The most linear memory a call may end with, unless the caller sets less. */
export const MEMORY_MAX = 64 * 1024 * 1024;
/** A module that will not be run, and why. Nothing of it was instantiated. */
export class PluginRefused extends Error {
    reason;
    detail;
    constructor(reason, detail) {
        super(`plugin refused (${reason}): ${detail}`);
        this.reason = reason;
        this.detail = detail;
    }
}
const NONE = { view: null, suggestion: null, rendered: null };
/** Checks `bytes` against `manifest`, compiles it, and returns a plugin to call; or refuses. */
export async function loadPlugin(bytes, manifest, options = {}) {
    const parsed = manifestSchema.safeParse(manifest);
    if (!parsed.success)
        throw new PluginRefused('manifest', parsed.error.issues[0].message);
    if (bytes.length !== manifest.module.bytes || bytes.length > MODULE_MAX) {
        throw new PluginRefused('digest', 'the module is not the size its manifest pins');
    }
    if (sha256Hex(bytes) !== manifest.module.sha256) {
        throw new PluginRefused('digest', 'the module is not the one its manifest pins');
    }
    // A copy the caller cannot change between the check and the compile.
    const pinned = bytes.slice();
    if (!WebAssembly.validate(pinned))
        throw new PluginRefused('invalid', 'not WebAssembly');
    const module = await WebAssembly.compile(pinned);
    const granted = grantedImports(manifest);
    for (const wanted of WebAssembly.Module.imports(module)) {
        if (wanted.module !== HOST_MODULE || wanted.kind !== 'function' || !granted.has(wanted.name)) {
            throw new PluginRefused('import', `${wanted.module}.${wanted.name} (${wanted.kind})`);
        }
    }
    const exported = new Map(WebAssembly.Module.exports(module).map((e) => [e.name, e.kind]));
    for (const [name, kind] of Object.entries(REQUIRED_EXPORTS)) {
        if (exported.get(name) !== kind)
            throw new PluginRefused('export', `${name} (${kind})`);
    }
    const memoryMax = Math.min(options.memoryMax ?? MEMORY_MAX, MEMORY_MAX);
    const reads = new Set(manifest.reads);
    const formats = new Set(manifest.formats);
    return {
        manifest,
        call(event, projections, file) {
            // A file of a format the manifest does not declare, or too large, is not offered at all.
            const offered = file !== undefined && formats.has(file.mediaType) && file.bytes.length <= FILE_MAX
                ? file.bytes
                : null;
            try {
                return run(module, granted, reads, memoryMax, event, projections, offered);
            }
            catch {
                return NONE;
            }
        },
    };
}
class Fault extends Error {
}
function run(module, granted, reads, memoryMax, event, projections, file) {
    let instance = null;
    const memory = () => {
        if (instance === null)
            throw new Fault('called before the instance exists');
        return new Uint8Array(instance.memory.buffer);
    };
    const slice = (ptr, len) => {
        const bytes = memory();
        if (ptr < 0 || len < 0 || ptr + len > bytes.length)
            throw new Fault('out of bounds');
        return bytes.slice(ptr, ptr + len);
    };
    const json = (ptr, len, max = OUTPUT_MAX) => {
        if (len > max)
            throw new Fault('output too large');
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(slice(ptr, len)));
    };
    let pending = null;
    let view = null;
    let suggestion = null;
    let rendered = null;
    let viewed = false;
    let suggested = false;
    let renderedOnce = false;
    const functions = {
        read(ptr, len) {
            const name = new TextDecoder('utf-8', { fatal: true }).decode(slice(ptr, len));
            const value = reads.has(name) ? projections[name] : undefined;
            if (value === undefined)
                return -1;
            pending = new TextEncoder().encode(JSON.stringify(value));
            return pending.length;
        },
        read_into(ptr) {
            if (pending === null)
                throw new Fault('nothing was read');
            const bytes = memory();
            if (ptr < 0 || ptr + pending.length > bytes.length)
                throw new Fault('out of bounds');
            bytes.set(pending, ptr);
            pending = null;
        },
        describe(ptr, len) {
            if (viewed)
                throw new Fault('a second view');
            viewed = true;
            view = json(ptr, len);
        },
        suggest(ptr, len) {
            if (suggested)
                throw new Fault('a second suggestion');
            suggested = true;
            suggestion = json(ptr, len);
        },
        file() {
            return file === null ? -1 : file.length;
        },
        file_into(ptr) {
            if (file === null)
                throw new Fault('no file was handed over');
            const bytes = memory();
            if (ptr < 0 || ptr + file.length > bytes.length)
                throw new Fault('out of bounds');
            bytes.set(file, ptr);
        },
        render(ptr, len) {
            if (renderedOnce)
                throw new Fault('a second rendering');
            renderedOnce = true;
            rendered = json(ptr, len, RENDER_MAX);
        },
    };
    const imports = {};
    for (const name of granted)
        imports[name] = functions[name];
    instance = new WebAssembly.Instance(module, { [HOST_MODULE]: imports })
        .exports;
    const input = new TextEncoder().encode(JSON.stringify(event));
    const ptr = instance.cosys_alloc(input.length);
    if (ptr <= 0 || ptr + input.length > instance.memory.buffer.byteLength)
        return NONE;
    memory().set(input, ptr);
    const status = instance.cosys_handle(ptr, input.length);
    if (status !== 0 || instance.memory.buffer.byteLength > memoryMax)
        return NONE;
    return { view, suggestion, rendered };
}
