/**
 * A WebAssembly module written byte by byte, for the host's tests: the modules that try to reach
 * more than they were granted (PLAN M22-3) are small enough to assemble here, so the suite needs no
 * second toolchain. Every value is an `i32`.
 *
 * @module
 */
import { sha256Hex } from '@cosys/crypto/hash';

import type { PluginManifest } from '../manifest.ts';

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
  readonly data?: readonly { readonly offset: number; readonly bytes: Uint8Array }[];
}

/** Opcodes the tests use. */
export const op = {
  call: 0x10,
  drop: 0x1a,
  localGet: 0x20,
  i32Const: 0x41,
  i32GeS: 0x4e,
  if: 0x04,
  else: 0x05,
  end: 0x0b,
  void: 0x40,
  memoryGrow: 0x40,
  loop: 0x03,
  br: 0x0c,
  unreachable: 0x00,
} as const;

/** Signed LEB128, for `i32.const`. */
export function sleb(value: number): number[] {
  const out: number[] = [];
  for (;;) {
    const byte = value & 0x7f;
    value >>= 7;
    if ((value === 0 && (byte & 0x40) === 0) || (value === -1 && (byte & 0x40) !== 0)) {
      out.push(byte);
      return out;
    }
    out.push(byte | 0x80);
  }
}

function uleb(value: number): number[] {
  const out: number[] = [];
  do {
    let byte = value & 0x7f;
    value >>>= 7;
    if (value !== 0) byte |= 0x80;
    out.push(byte);
  } while (value !== 0);
  return out;
}

const name = (text: string) => {
  const bytes = [...new TextEncoder().encode(text)];
  return [...uleb(bytes.length), ...bytes];
};
const vec = (items: readonly number[][]) => [...uleb(items.length), ...items.flat()];
const section = (id: number, body: number[]) => [id, ...uleb(body.length), ...body];

export function assemble(spec: ModuleSpec): Uint8Array {
  const imports = spec.imports ?? [];
  const types: string[] = [];
  const typeOf = (params: number, results: number) => {
    const key = `${params}:${results}`;
    if (!types.includes(key)) types.push(key);
    return types.indexOf(key);
  };
  const importTypes = imports.map((i) => typeOf(i.params, i.results));
  const funcTypes = spec.functions.map((f) => typeOf(f.params, f.results));

  const out = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  out.push(
    ...section(
      1,
      vec(
        types.map((key) => {
          const [params, results] = key.split(':').map(Number) as [number, number];
          return [
            0x60,
            ...uleb(params),
            ...Array(params).fill(0x7f),
            ...uleb(results),
            ...Array(results).fill(0x7f),
          ];
        }),
      ),
    ),
  );
  if (imports.length > 0) {
    out.push(
      ...section(
        2,
        vec(
          imports.map((i, n) => [
            ...name(i.module),
            ...name(i.name),
            0x00,
            ...uleb(importTypes[n]!),
          ]),
        ),
      ),
    );
  }
  out.push(...section(3, vec(funcTypes.map((t) => uleb(t)))));
  if (spec.memory !== undefined) out.push(...section(5, vec([[0x00, ...uleb(spec.memory)]])));
  const exports: number[][] = [];
  if (spec.memory !== undefined) exports.push([...name('memory'), 0x02, 0x00]);
  spec.functions.forEach((f, n) => {
    if (f.export !== undefined)
      exports.push([...name(f.export), 0x00, ...uleb(imports.length + n)]);
  });
  out.push(...section(7, vec(exports)));
  out.push(
    ...section(
      10,
      vec(
        spec.functions.map((f) => {
          const body = [0x00, ...f.body, op.end];
          return [...uleb(body.length), ...body];
        }),
      ),
    ),
  );
  if (spec.data !== undefined && spec.data.length > 0) {
    out.push(
      ...section(
        11,
        vec(
          spec.data.map((d) => [
            0x00,
            op.i32Const,
            ...sleb(d.offset),
            op.end,
            ...uleb(d.bytes.length),
            ...d.bytes,
          ]),
        ),
      ),
    );
  }
  return new Uint8Array(out);
}

/** A manifest that pins `bytes`, with the grants a test gives it. */
export function manifestFor(
  bytes: Uint8Array,
  grants: PluginManifest['grants'] = ['read', 'describe', 'suggest'],
): PluginManifest {
  return {
    id: 'test-plugin',
    version: '0.0.1',
    abi: 1,
    provider: 'core',
    module: { sha256: sha256Hex(bytes), bytes: bytes.length },
    grants,
    reads: grants.includes('read') ? ['posts'] : [],
    views: grants.includes('describe') ? ['conversations'] : [],
    formats: grants.includes('render') ? ['application/pdf'] : [],
  };
}

/** `i32.const value`. */
export const i32 = (value: number): number[] => [op.i32Const, ...sleb(value)];

/** Pushes each argument, then calls the function at `index` (an import's, or a function's). */
export const call = (index: number, ...args: number[]): number[] => [
  ...args.flatMap(i32),
  op.call,
  index,
];
