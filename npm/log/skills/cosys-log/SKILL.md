---
name: cosys-log
description: Add typed logging with @cosys/log, where an app declares every code it may log and its fields. Use when adding a log line, setting up the logger, a sink or crash handlers, or fixing a type error at a log call.
---

# @cosys/log

A call names a code from the app's catalogue and that code's fields. There is no free-text message, so
nothing private slips in through one.

```ts
import { errorFields, Logger } from '@cosys/log/logger';
import type { CoreLogFields, ErrorFields, LogRecord, LogSink } from '@cosys/log/types';

interface Codes extends CoreLogFields {
  'sync.started': { readonly peers: number };
  'sync.failed': ErrorFields;
}

const log = new Logger<Codes>({ consoleLevel: 'error', deviceId: 'device-1' });
log.info('sync.started', { peers: 2 });

try {
  throw new TypeError('could not reach 01HX...');
} catch (error) {
  log.warn('sync.failed', errorFields(error)); // the name and the stack frames, never the message
}
```

Records wait in memory until a sink is attached, so failures before the database opens are kept:

```ts
const kept: LogRecord[] = [];
const sink: LogSink = {
  write: async (records) => {
    kept.push(...records);
  },
};
log.attachSink(sink);
await log.flush();
kept.map((r) => [r.level, r.code]); // => [['info', 'sync.started'], ['warn', 'sync.failed']]
JSON.stringify(kept).includes('could not reach'); // => false
```

## Rules

- Import from `@cosys/log/logger`, `@cosys/log/crash` and `@cosys/log/types`. There is no root import.
- To log something new, add a code to the catalogue first. Name it `area.event`.
- Fields are strings, numbers, booleans or null. Log a count or an id, never a person's record, a name,
  a key or an error's message.
- Do not `await` a log call. It queues and returns.
- Call `installCrashHandlers(log)` from `@cosys/log/crash` once, at the start.
- `consoleLevel` changes what is printed. The sink gets every record.

More: [README](../../README.md).
