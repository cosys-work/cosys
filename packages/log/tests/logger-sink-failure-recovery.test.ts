import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Logger } from '../src/logger.ts';
import type { CoreLogFields, LogRecord, LogSink } from '../src/types.ts';

interface TestFields extends CoreLogFields {
  'test.msg': { readonly n: number };
}

describe('Logger sink failure recovery and buffer bound', () => {
  it('schedules a retry flush after a transient sink failure so buffered logs drain without new log calls', async () => {
    const scheduled: (() => void)[] = [];
    const written: LogRecord[] = [];
    let shouldFail = true;

    const logger = new Logger<TestFields>({
      consoleLevel: 'silent',
      schedule: (cb) => {
        scheduled.push(cb);
        return scheduled.length;
      },
      cancel: () => {},
      console: { debug() {}, info() {}, warn() {}, error() {} },
    });

    const sink: LogSink = {
      async write(batch) {
        if (shouldFail) throw new Error('transient sqlite lock');
        written.push(...batch);
      },
    };

    logger.info('test.msg', { n: 1 });
    logger.info('test.msg', { n: 2 });
    logger.attachSink(sink);

    // Let attachSink's initial flush settle and fail.
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(written.length, 0);
    assert.equal(logger.buffered().length, 2);
    assert.equal(
      scheduled.length,
      1,
      'a retry flush timer must be scheduled after sink.write fails',
    );

    // Sink recovers; firing the scheduled retry drains the buffered records.
    shouldFail = false;
    scheduled.shift()!();
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(logger.buffered().length, 0);
    assert.equal(written.length, 2);
  });

  it('enforces MAX_BUFFER (500) and records drops when concurrent logs arrive during a failing flush', async () => {
    const written: LogRecord[] = [];
    let failOnce = true;

    const logger = new Logger<TestFields>({
      consoleLevel: 'silent',
      schedule: () => 1,
      cancel: () => {},
      console: { debug() {}, info() {}, warn() {}, error() {} },
    });

    const sink: LogSink = {
      async write(batch) {
        if (failOnce) {
          failOnce = false;
          // Fill queue to cap while the flush is in flight.
          for (let i = 0; i < 500; i += 1) {
            logger.info('test.msg', { n: 1000 + i });
          }
          throw new Error('disk busy');
        }
        written.push(...batch);
      },
    };

    // Seed 50 records and attach without auto-draining by failing on first write.
    for (let i = 0; i < 50; i += 1) {
      logger.info('test.msg', { n: i });
    }
    logger.attachSink(sink);
    await Promise.resolve();
    await Promise.resolve();

    assert.ok(
      logger.buffered().length <= 500,
      `buffered length ${logger.buffered().length} must not exceed MAX_BUFFER (500)`,
    );

    // Next flush succeeds and emits a log.dropped notice for the 50 overflowed records.
    await logger.flush();
    const dropNotice = written.find((r) => r.code === 'log.dropped');
    assert.ok(dropNotice, 'overflow dropped on sink-failure requeue must emit log.dropped');
    assert.equal(JSON.parse(dropNotice!.fields).count, 50);
  });

  it('keeps the count of dropped records when the sink fails more than once', async () => {
    const written: LogRecord[] = [];
    let failing = true;
    const logger = new Logger<TestFields>({
      consoleLevel: 'silent',
      schedule: () => 1,
      cancel: () => {},
      console: { debug() {}, info() {}, warn() {}, error() {} },
    });
    for (let i = 0; i < 520; i += 1) logger.info('test.msg', { n: i });
    logger.attachSink({
      async write(batch) {
        if (failing) throw new Error('disk busy');
        written.push(...batch);
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    await logger.flush();
    await logger.flush();
    failing = false;
    while (logger.buffered().length > 0) await logger.flush();

    const kept = written.filter((r) => r.code === 'test.msg').length;
    const told = written
      .filter((r) => r.code === 'log.dropped')
      .reduce((total, r) => total + (JSON.parse(r.fields) as { count: number }).count, 0);
    assert.equal(kept, 500);
    assert.equal(told, 20);
  });
});
