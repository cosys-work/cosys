import { beforeEach, describe, expect, it, vi } from 'vitest';

import { Logger, errorFields, redactRuntimeReason, runtimeErrorFields } from '../src/logger.ts';
import { installCrashHandlers } from '../src/crash.ts';
import type { CoreLogFields, LogRecord, LogSink, LogValue } from '../src/types.ts';

/**
 * A loose catalogue for exercising the logger itself. An app's real catalogue is
 * closed; these tests are about the queue, not the vocabulary.
 */
type TestFields = CoreLogFields & Record<string, Readonly<Record<string, LogValue | undefined>>>;

function recordingSink() {
  const written: LogRecord[] = [];
  const sink: LogSink & { fail: boolean } = {
    fail: false,
    async write(records) {
      if (sink.fail) throw new Error('database is closed');
      written.push(...records);
    },
  };
  return { sink, written };
}

/** A schedule that never fires on its own, so a test decides when a flush happens. */
function manualScheduler() {
  const pending: (() => void)[] = [];
  return {
    schedule: (callback: () => void) => {
      pending.push(callback);
      return pending.length;
    },
    cancel: () => {},
    async run() {
      const due = pending.splice(0, pending.length);
      for (const callback of due) callback();
      await Promise.resolve();
    },
    get size() {
      return pending.length;
    },
  };
}

const quietConsole = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });

function makeLogger(overrides: Partial<ConstructorParameters<typeof Logger>[0]> = {}) {
  const clock = manualScheduler();
  const out = quietConsole();
  const logger = new Logger<TestFields>({
    deviceId: 'device-1',
    consoleLevel: 'silent',
    schedule: clock.schedule,
    cancel: clock.cancel,
    console: out,
    ...overrides,
  });
  return { logger, clock, out };
}

describe('the log call itself', () => {
  it('returns without waiting for the sink (ADR-12: never awaited, never blocking)', () => {
    const { logger } = makeLogger();
    let writes = 0;
    // A write that never settles — a database mid-checkpoint on a slow phone.
    logger.attachSink({
      write: () => {
        writes += 1;
        return new Promise<void>(() => {});
      },
    });

    logger.info('app.start', { coldStart: true });
    expect(logger.buffered()).toHaveLength(1);

    void logger.flush();
    expect(writes).toBe(1);

    // The outstanding write blocks nothing: the next call still returns at once.
    expect(logger.info('app.foreground')).toBeUndefined();
    expect(logger.buffered()).toHaveLength(1);
  });

  it('holds records in memory until a sink is attached (§Bootstrap)', async () => {
    const { logger } = makeLogger();
    logger.error('db.open.failed', { errorName: 'Error', stack: '' });
    expect(logger.buffered()).toHaveLength(1);

    const { sink, written } = recordingSink();
    logger.attachSink(sink);
    await Promise.resolve();
    expect(written.map((row) => row.code)).toEqual(['db.open.failed']);
  });

  it('stamps every row with an id, an offset timestamp, the level and the device', async () => {
    const { logger } = makeLogger({ now: () => new Date('2026-09-16T05:30:00.000Z') });
    const { sink, written } = recordingSink();
    logger.attachSink(sink);
    logger.warn('migration.applied', { tag: '0003_app_log', ms: 12 });
    await logger.flush();

    expect(written).toHaveLength(1);
    expect(written[0]!.id).toHaveLength(26);
    expect(written[0]!.at).toMatch(/^\d{4}-\d{2}-\d{2}T.*[+-]\d{2}:\d{2}$/);
    expect(written[0]!.level).toBe('warn');
    expect(written[0]!.deviceId).toBe('device-1');
    expect(JSON.parse(written[0]!.fields)).toEqual({ tag: '0003_app_log', ms: 12 });
  });
});

describe('field normalisation', () => {
  let logger: Logger<TestFields>;
  let written: LogRecord[];

  beforeEach(async () => {
    const made = makeLogger();
    logger = made.logger;
    const sink = recordingSink();
    written = sink.written;
    logger.attachSink(sink.sink);
  });

  const fieldsOf = async (fields: Record<string, unknown>) => {
    logger.info('parser.result', fields as never);
    await logger.flush();
    return JSON.parse(written.at(-1)!.fields) as Record<string, unknown>;
  };

  it('drops undefined rather than storing null', async () => {
    expect(await fieldsOf({ parser: 'lab', fields: undefined })).toEqual({ parser: 'lab' });
  });

  it('truncates a long string', async () => {
    const result = await fieldsOf({ parser: 'x'.repeat(5000) });
    expect((result.parser as string).length).toBe(200);
  });

  it('turns a non-finite number into null rather than into the string "NaN"', async () => {
    expect(await fieldsOf({ confidence: Number.NaN })).toEqual({ confidence: null });
  });

  it('drops an object, which is the escape hatch ADR-12 exists to close', async () => {
    // The types forbid this; the runtime guard is what makes it true of a JS caller too.
    expect(await fieldsOf({ parser: 'lab', leak: { glucoseMgdl: 180 } })).toEqual({
      parser: 'lab',
    });
  });
});

describe('the buffer', () => {
  it('drops the oldest when full and says so, so a gap reads as a gap', async () => {
    const { logger } = makeLogger();
    for (let index = 0; index < 520; index += 1) {
      logger.info('reminder.scheduled', { count: index });
    }
    expect(logger.buffered()).toHaveLength(500);
    // The first 20 went; the newest survived.
    const first = JSON.parse(logger.buffered()[0]!.fields) as { count: number };
    expect(first.count).toBe(20);

    const { sink, written } = recordingSink();
    logger.attachSink(sink);
    await Promise.resolve();
    expect(written[0]!.code).toBe('log.dropped');
    expect(JSON.parse(written[0]!.fields)).toEqual({ count: 20 });
  });

  it('writes in batches rather than one row at a time', async () => {
    const { logger, clock } = makeLogger();
    const calls: number[] = [];
    logger.attachSink({
      async write(records) {
        calls.push(records.length);
      },
    });
    for (let index = 0; index < 120; index += 1) logger.info('app.foreground');
    await logger.flush();
    await clock.run();
    await clock.run();
    expect(calls[0]).toBe(50);
    expect(calls.every((size) => size <= 50)).toBe(true);
  });
});

describe('a failing sink', () => {
  it('puts the batch back and does not spin against an unhappy database', async () => {
    const { logger, out } = makeLogger();
    const { sink, written } = recordingSink();
    sink.fail = true;
    logger.attachSink(sink);
    logger.error('db.open.failed', { errorName: 'Error', stack: '' });
    await logger.flush();

    expect(written).toHaveLength(0);
    expect(logger.buffered()).toHaveLength(1);
    // The failure cannot be logged through the sink, so it is printed unconditionally.
    expect(out.error).toHaveBeenCalledWith(expect.stringContaining('log.sink.failed'));

    sink.fail = false;
    await logger.flush();
    expect(written.map((row) => row.code)).toEqual(['db.open.failed']);
  });
});

describe('console verbosity', () => {
  it('is the only thing a build may vary — the row is written either way (ADR-12)', async () => {
    const { logger, out } = makeLogger({ consoleLevel: 'error' });
    const { sink, written } = recordingSink();
    logger.attachSink(sink);

    logger.debug('app.foreground');
    logger.warn('reminder.permission', { granted: false });
    logger.error('ocr.failed', { errorName: 'Error', stack: '' });
    await logger.flush();

    expect(out.debug).not.toHaveBeenCalled();
    expect(out.warn).not.toHaveBeenCalled();
    expect(out.error).toHaveBeenCalledTimes(1);
    expect(written).toHaveLength(3);
  });
});

describe('errorFields', () => {
  it('keeps the name and the frames and drops the message', () => {
    const error = new Error('glucose 243 mg/dL failed to save for Ram Bahadur');
    error.name = 'SaveError';
    const fields = errorFields(error);
    expect(fields.errorName).toBe('SaveError');
    expect(fields.stack).not.toContain('243');
    expect(fields.stack).not.toContain('Ram');
    expect(fields.stack).toMatch(/^at /);
  });

  it('handles a thrown non-Error without interpolating it', () => {
    expect(errorFields({ glucoseMgdl: 180 })).toEqual({ errorName: 'object', stack: '' });
    expect(errorFields('180 mg/dL')).toEqual({ errorName: 'string', stack: '' });
  });

  it('drops every line of a message, one shaped like a frame included', () => {
    const { stack } = errorFields(
      new Error('could not save\nat reading 312 for Ram\n  at 243:10:5'),
    );
    expect(stack).toMatch(/^at /);
    expect(stack).not.toMatch(/312|Ram|243/);
    // One changed after it was thrown is not in the stack to be found, and still is no frame.
    const changed = new Error('could not save\nat reading 312 for Ram');
    changed.message = 'something else';
    expect(errorFields(changed).stack).not.toMatch(/312|Ram/);
  });

  it('keeps the frames of each engine', () => {
    const error = new Error('x');
    const frames = [
      'at save (address at index.android.bundle:1:52311)',
      'at apply (native)',
      'at new Promise (<anonymous>)',
      'at async Promise.all (index 0)',
      'at file.js:3:7',
    ];
    error.stack = `Error: x\n    ${frames.join('\n    ')}`;
    expect(errorFields(error).stack).toBe(frames.join(' | '));
  });

  it('bounds the stack', () => {
    const error = new Error('x');
    error.stack = `Error: x\n${'    at frame (file.js:1:1)\n'.repeat(200)}`;
    expect(errorFields(error).stack.length).toBeLessThanOrEqual(200);
  });
});

describe('crash capture', () => {
  it('logs a fatal, flushes, and still calls the handler that was there', () => {
    const { logger } = makeLogger();
    const { sink, written } = recordingSink();
    logger.attachSink(sink);

    const previous = vi.fn();
    const holder = globalThis as { ErrorUtils?: unknown };
    let installed: ((error: unknown, isFatal?: boolean) => void) | undefined;
    holder.ErrorUtils = {
      getGlobalHandler: () => previous,
      setGlobalHandler: (handler: (error: unknown, isFatal?: boolean) => void) => {
        installed = handler;
      },
    };

    const uninstall = installCrashHandlers(logger);
    const boom = new Error('boom');
    installed!(boom, true);

    expect(logger.buffered().length + written.length).toBeGreaterThan(0);
    expect(previous).toHaveBeenCalledWith(boom, true);
    uninstall();
    delete holder.ErrorUtils;
  });

  it('distinguishes a non-fatal from a fatal', async () => {
    const { logger } = makeLogger();
    const holder = globalThis as { ErrorUtils?: unknown };
    let installed: ((error: unknown, isFatal?: boolean) => void) | undefined;
    holder.ErrorUtils = {
      setGlobalHandler: (handler: (error: unknown, isFatal?: boolean) => void) => {
        installed = handler;
      },
    };
    const uninstall = installCrashHandlers(logger);
    installed!(new Error('soft'), false);
    expect(logger.buffered().at(-1)!.code).toBe('crash.nonfatal');
    uninstall();
    delete holder.ErrorUtils;
  });

  it('installs cleanly where neither hook exists', () => {
    const { logger } = makeLogger();
    expect(() => installCrashHandlers(logger)()).not.toThrow();
  });
});

describe('the runtime reason on tier1.engine.failed (ADR-12, 2026-09-28)', () => {
  it('keeps what the runtime said', () => {
    expect(redactRuntimeReason(new Error('Context is busy'))).toBe('Context is busy');
  });

  it('removes anything the runtime quoted, which is where echoed input sits', () => {
    const echoed = new Error(`Failed to parse grammar near "did I take my metformin today" at 12`);
    expect(redactRuntimeReason(echoed)).toBe('Failed to parse grammar near "…" at 12');
    expect(redactRuntimeReason(new Error("bad token 'my sugar was 320'"))).toBe('bad token "…"');
    expect(redactRuntimeReason(new Error('prompt “महिनाको औसत” too long'))).toBe(
      'prompt "…" too long',
    );
  });

  it('cuts a long message, so an unquoted echo of a prompt does not reach the log', () => {
    expect(redactRuntimeReason(new Error('x'.repeat(1000)))).toHaveLength(160);
  });

  it('says nothing for a value that is not an error or a string', () => {
    expect(redactRuntimeReason({ reading: 320 })).toBe('');
    expect(runtimeErrorFields(new Error('stopped')).runtimeReason).toBe('stopped');
  });
});
