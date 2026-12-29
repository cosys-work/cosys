import { describe, expect, it } from 'vitest';

import { loadPlugin, PluginRefused } from '../src/host.ts';
import { assemble, call, i32, manifestFor, op, type Func, type Import } from '../src/test-support/wasm.ts';

/** The module host refuses what reaches past its manifest (ADR-21 §7; PLAN M22-2, M22-3). */

const HOST: Import[] = [
  { module: 'cosys', name: 'read', params: 2, results: 1 },
  { module: 'cosys', name: 'read_into', params: 1, results: 0 },
  { module: 'cosys', name: 'describe', params: 2, results: 0 },
  { module: 'cosys', name: 'suggest', params: 2, results: 0 },
];
const [READ, READ_INTO, DESCRIBE] = [0, 1, 2] as const;
const alloc: Func = { export: 'cosys_alloc', params: 1, results: 1, body: i32(1024) };
const handle = (body: number[], status = 0): Func => ({
  export: 'cosys_handle',
  params: 2,
  results: 1,
  body: [...body, ...i32(status)],
});
const text = (s: string) => new TextEncoder().encode(s);
const NONE = { view: null, suggestion: null, rendered: null };

/** A module that imports `imports` and does nothing. */
const importing = (imports: Import[]) =>
  assemble({ imports, functions: [alloc, handle([])], memory: 1 });

async function refusal(bytes: Uint8Array, manifest = manifestFor(bytes)) {
  try {
    await loadPlugin(bytes, manifest);
  } catch (error) {
    if (error instanceof PluginRefused) return error.reason;
    throw error;
  }
  return null;
}

describe('a module is refused before it runs', () => {
  it('when its bytes are not the ones its manifest pins', async () => {
    const bytes = importing(HOST);
    const manifest = manifestFor(bytes);
    const changed = bytes.slice();
    changed[changed.length - 1] = changed[changed.length - 1]! ^ 1;
    expect(await refusal(changed, manifest)).toBe('digest');
    expect(await refusal(bytes.slice(0, -1), manifest)).toBe('digest');
  });

  it('when it is not WebAssembly', async () => {
    expect(await refusal(text('<script>'))).toBe('invalid');
  });

  it('when it imports WASI, a function nobody granted, or one from another module', async () => {
    const wasi = {
      module: 'wasi_snapshot_preview1',
      name: 'fd_write',
      params: 4,
      results: 1,
    } as const;
    expect(await refusal(importing([wasi]))).toBe('import');
    expect(
      await refusal(importing([{ module: 'cosys', name: 'clock', params: 0, results: 1 }])),
    ).toBe('import');
    expect(await refusal(importing([{ module: 'env', name: 'read', params: 2, results: 1 }]))).toBe(
      'import',
    );
  });

  it('when it imports a host function its manifest does not grant', async () => {
    const bytes = importing(HOST.slice(0, 1));
    expect(await refusal(bytes, manifestFor(bytes, ['describe']))).toBe('import');
    expect(await refusal(bytes, manifestFor(bytes, ['read', 'describe']))).toBeNull();
  });

  it('when it does not export what the ABI calls', async () => {
    expect(await refusal(assemble({ functions: [alloc], memory: 1 }))).toBe('export');
    expect(await refusal(assemble({ functions: [alloc, handle([])] }))).toBe('export');
  });

  it('when its manifest reads without a grant to read', async () => {
    const bytes = importing([]);
    const manifest = { ...manifestFor(bytes, ['describe']), reads: ['posts' as const] };
    expect(await refusal(bytes, manifest)).toBe('manifest');
  });
});

describe('a running module reaches only what it was given', () => {
  const NAME = 2000;
  const OUT = 3000;
  const LEAKED = text('{"leaked":true}');
  const REFUSED = text('{"refused":true}');

  /**
   * Reads the projection `name`, then describes LEAKED if the host gave it anything, and
   * REFUSED either way. A second describe traps, so a leak ends the call with nothing at all.
   */
  const asking = (name: string) =>
    assemble({
      imports: HOST,
      memory: 1,
      data: [
        { offset: NAME, bytes: text(name) },
        { offset: OUT, bytes: LEAKED },
        { offset: OUT + 100, bytes: REFUSED },
      ],
      functions: [
        alloc,
        handle([
          ...call(READ, NAME, name.length),
          ...i32(0),
          op.i32GeS,
          op.if,
          op.void,
          ...call(DESCRIBE, OUT, LEAKED.length),
          op.end,
          ...call(DESCRIBE, OUT + 100, REFUSED.length),
        ]),
      ],
    });

  it('reads nothing its manifest does not list, or the patient did not give', async () => {
    const vitals = asking('vitals');
    const plugin = await loadPlugin(vitals, manifestFor(vitals));
    expect(plugin.call({}, { vitals: { glucose: 1 } })).toEqual({
      view: { refused: true },
      suggestion: null,
      rendered: null,
    });

    const posts = asking('posts');
    const reader = await loadPlugin(posts, manifestFor(posts));
    expect(reader.call({}, {}).view).toEqual({ refused: true });
    expect(reader.call({}, { posts: [] })).toEqual(NONE);
  });

  it('reads a granted projection into its own memory, and only after asking for it', async () => {
    // describe(OUT, read("posts")) after read_into(OUT): OUT is pushed first for describe.
    const ordered = (body: number[]) =>
      assemble({
        imports: HOST,
        memory: 1,
        data: [{ offset: NAME, bytes: text('posts') }],
        functions: [alloc, handle([...i32(OUT), ...body, op.call, DESCRIBE])],
      });
    const askFirst = ordered([...call(READ, NAME, 5), ...call(READ_INTO, OUT)]);
    const plugin = await loadPlugin(askFirst, manifestFor(askFirst));
    expect(plugin.call({}, { posts: { me: 'a' } }).view).toEqual({ me: 'a' });

    const takeFirst = ordered([...call(READ_INTO, OUT), ...call(READ, NAME, 5)]);
    const early = await loadPlugin(takeFirst, manifestFor(takeFirst));
    expect(early.call({}, { posts: { me: 'a' } })).toEqual(NONE);
  });

  it('ends a call with nothing when it describes twice, out of bounds, or grows past the limit', async () => {
    const braces = [{ offset: OUT, bytes: text('{}') }];
    const twice = assemble({
      imports: HOST,
      memory: 1,
      data: braces,
      functions: [alloc, handle([...call(DESCRIBE, OUT, 2), ...call(DESCRIBE, OUT, 2)])],
    });
    expect((await loadPlugin(twice, manifestFor(twice))).call({}, {})).toEqual(NONE);

    const outside = assemble({
      imports: HOST,
      memory: 1,
      functions: [alloc, handle(call(DESCRIBE, 65_530, 100))],
    });
    expect((await loadPlugin(outside, manifestFor(outside))).call({}, {})).toEqual(NONE);

    const growing = assemble({
      imports: HOST,
      memory: 1,
      data: braces,
      functions: [
        alloc,
        handle([...i32(4), op.memoryGrow, 0x00, op.drop, ...call(DESCRIBE, OUT, 2)]),
      ],
    });
    const tight = await loadPlugin(growing, manifestFor(growing), { memoryMax: 2 * 65_536 });
    expect(tight.call({}, {})).toEqual(NONE);
    const roomy = await loadPlugin(growing, manifestFor(growing));
    expect(roomy.call({}, {}).view).toEqual({});
  });

  it('keeps nothing from one event to the next', async () => {
    // Describes the byte at OUT, then stores '1' there: a kept instance would describe 1 next.
    const STORE8 = [0x3a, 0x00, 0x00];
    const bytes = assemble({
      imports: HOST,
      memory: 1,
      data: [{ offset: OUT, bytes: text('0') }],
      functions: [alloc, handle([...call(DESCRIBE, OUT, 1), ...i32(OUT), ...i32(0x31), ...STORE8])],
    });
    const plugin = await loadPlugin(bytes, manifestFor(bytes));
    expect(plugin.call({}, {}).view).toBe(0);
    expect(plugin.call({}, {}).view).toBe(0);
  });

  it('treats a status other than 0 as nothing said', async () => {
    const bytes = assemble({
      imports: HOST,
      memory: 1,
      data: [{ offset: OUT, bytes: text('{}') }],
      functions: [alloc, handle(call(DESCRIBE, OUT, 2), 1)],
    });
    expect((await loadPlugin(bytes, manifestFor(bytes))).call({}, {})).toEqual(NONE);
  });
});

describe('a renderer is handed one file, of a format it declares (M22-6)', () => {
  const RENDER_HOST: Import[] = [
    { module: 'cosys', name: 'file', params: 0, results: 1 },
    { module: 'cosys', name: 'file_into', params: 1, results: 0 },
    { module: 'cosys', name: 'render', params: 2, results: 0 },
  ];
  const [FILE, FILE_INTO, RENDER] = [0, 1, 2] as const;
  const INTO = 4096;
  const ELSE = 2000;
  const NOTHING = text('{"nothing":true}');
  const pdf = (bytes: Uint8Array) => ({ mediaType: 'application/pdf', bytes });

  /** Renders the file it was handed as it is, or NOTHING when it was handed none. */
  const echo = (renders = 1) =>
    assemble({
      imports: RENDER_HOST,
      memory: 1,
      data: [{ offset: ELSE, bytes: NOTHING }],
      functions: [
        alloc,
        handle([
          op.call,
          FILE,
          ...i32(0),
          op.i32GeS,
          op.if,
          op.void,
          ...call(FILE_INTO, INTO),
          ...Array.from({ length: renders }, () => [
            ...i32(INTO),
            op.call,
            FILE,
            op.call,
            RENDER,
          ]).flat(),
          op.else,
          ...call(RENDER, ELSE, NOTHING.length),
          op.end,
        ]),
      ],
    });

  it('reads the file into its own memory and renders it', async () => {
    const bytes = echo();
    const plugin = await loadPlugin(bytes, manifestFor(bytes, ['render']));
    expect(plugin.call({}, {}, pdf(text('{"pages":1}'))).rendered).toEqual({ pages: 1 });
  });

  it('is handed nothing of a format its manifest does not declare, or with no file', async () => {
    const bytes = echo();
    const plugin = await loadPlugin(bytes, manifestFor(bytes, ['render']));
    const sound = { mediaType: 'audio/mpeg', bytes: text('{"leaked":true}') };
    expect(plugin.call({}, {}, sound).rendered).toEqual({ nothing: true });
    expect(plugin.call({}, {}).rendered).toEqual({ nothing: true });
  });

  it('is refused the file functions without the grant, and renders once per event', async () => {
    const bytes = echo();
    expect(await refusal(bytes, manifestFor(bytes, ['describe']))).toBe('import');
    const twice = echo(2);
    const plugin = await loadPlugin(twice, manifestFor(twice, ['render']));
    expect(plugin.call({}, {}, pdf(text('{}')))).toEqual(NONE);
  });

  it('declares formats exactly when it is granted render', async () => {
    const bytes = echo();
    expect(await refusal(bytes, { ...manifestFor(bytes, ['render']), formats: [] })).toBe(
      'manifest',
    );
  });
});
