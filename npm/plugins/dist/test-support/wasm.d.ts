import type { PluginManifest } from '../manifest.js';
export interface Import {
    readonly module: string;
    readonly name: string;
    readonly params: number;
    readonly results: 0 | 1;
}
export interface Func {
    /** Exported under this name, when set. */
    readonly export?: string;
    readonly params: number;
    readonly results: 0 | 1;
    /** The body's instructions, without the trailing `end`. */
    readonly body: readonly number[];
}
export interface ModuleSpec {
    readonly imports?: readonly Import[];
    readonly functions: readonly Func[];
    /** Pages of memory, exported as `memory`; none when omitted. */
    readonly memory?: number;
    readonly data?: readonly {
        readonly offset: number;
        readonly bytes: Uint8Array;
    }[];
}
/** Opcodes the tests use. */
export declare const op: {
    readonly call: 16;
    readonly drop: 26;
    readonly localGet: 32;
    readonly i32Const: 65;
    readonly i32GeS: 78;
    readonly if: 4;
    readonly else: 5;
    readonly end: 11;
    readonly void: 64;
    readonly memoryGrow: 64;
    readonly loop: 3;
    readonly br: 12;
    readonly unreachable: 0;
};
/** Signed LEB128, for `i32.const`. */
export declare function sleb(value: number): number[];
export declare function assemble(spec: ModuleSpec): Uint8Array;
/** A manifest that pins `bytes`, with the grants a test gives it. */
export declare function manifestFor(bytes: Uint8Array, grants?: PluginManifest['grants']): PluginManifest;
/** `i32.const value`. */
export declare const i32: (value: number) => number[];
/** Pushes each argument, then calls the function at `index` (an import's, or a function's). */
export declare const call: (index: number, ...args: number[]) => number[];
