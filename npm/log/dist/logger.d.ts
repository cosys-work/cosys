/**
 * The typed logger: a {@link Logger} over an app's code catalogue, writing through a
 * {@link LogSink} it is given.
 *
 * ADR-12 §Writing. The queue is the whole design:
 *
 * - **A log call is never awaited and never blocks.** It appends to an array and returns.
 *   Logging must not contend with the UI thread or with a save.
 * - **The oldest are dropped when the buffer is full**, and the drop is itself logged, so
 *   a gap in the log reads as a gap rather than as silence.
 * - **Records made before the database opens buffer in memory** and flush once it is up.
 *   Without this, a failure in connection setup or in the migration runner is invisible —
 *   which is exactly how the op-sqlite v18 driver bug stayed hidden while behaving
 *   wrongly on every launch (ADR-02).
 *
 * Build parity (ADR-12): there is no `__DEV__` branch anywhere below. Every build
 * records the same rows. `consoleLevel` is the one thing a build may vary, and it changes
 * only what is printed.
 *
 * @module
 */
import { type CoreLogFields, type LogLevel, type LogRecord, type LogSink } from './types.js';
/** How a {@link Logger} is set up. Every option has a default. */
export interface LoggerOptions {
    /** Below this level nothing is printed. Rows are written regardless (ADR-12). */
    readonly consoleLevel?: LogLevel | 'silent';
    /** Written into every record. Default `unknown`, until {@link Logger.configure} sets it. */
    readonly deviceId?: string;
    /** The clock records are stamped with. Default the system clock. */
    readonly now?: () => Date;
    /** Injected in tests; production uses the global. */
    readonly schedule?: (callback: () => void, ms: number) => unknown;
    /** Cancels what `schedule` returned. Injected in tests; production uses the global. */
    readonly cancel?: (handle: unknown) => void;
    /** Where printed lines go. Default the global `console`. */
    readonly console?: Pick<Console, 'debug' | 'info' | 'warn' | 'error'>;
}
/**
 * Typed by the app's code catalogue `F`, which has to declare the logger's own codes
 * (`CoreLogFields`). TApp's `log` is a `Logger<LogFields>`.
 */
export declare class Logger<F extends CoreLogFields = CoreLogFields> {
    private queue;
    private sink;
    private timer;
    private flushing;
    private dropped;
    private deviceId;
    private consoleLevel;
    private readonly now;
    private readonly schedule;
    private readonly cancel;
    private readonly out;
    /** Makes a logger with no sink: records buffer in memory until {@link attachSink}. */
    constructor(options?: LoggerOptions);
    /** Changes the console threshold or the device id; an option left out is kept. */
    configure(options: Pick<LoggerOptions, 'consoleLevel' | 'deviceId'>): void;
    /** Attaches the database sink and flushes everything buffered since startup. */
    attachSink(sink: LogSink): void;
    /** Detaches the sink — used by `purge`, which closes and reopens the database. */
    detachSink(): void;
    /** Records `code` at debug level, with the fields its catalogue entry declares. Never blocks. */
    debug<C extends keyof F & string>(code: C, fields?: F[C]): void;
    /** Records `code` at info level. Never blocks. */
    info<C extends keyof F & string>(code: C, fields?: F[C]): void;
    /** Records `code` at warn level. Never blocks. */
    warn<C extends keyof F & string>(code: C, fields?: F[C]): void;
    /** Records `code` at error level. Never blocks. */
    error<C extends keyof F & string>(code: C, fields?: F[C]): void;
    /** Builds the row: a ULID, the time with its offset, and the fields normalised. */
    private makeRecord;
    /** Queues a record, dropping the oldest when the buffer is full, and prints it. */
    private record;
    /** Prints a record when its level is at or above the console threshold. */
    private print;
    /** Starts the flush timer, unless one is running or there is no sink yet. */
    private scheduleFlush;
    /**
     * Writes one batch. Failure is not retried in place — the records go back to the front
     * of the queue and the next flush, one interval later, picks them up, so a transient database
     * error neither strands them nor turns into a busy loop against a database already unhappy.
     */
    flush(): Promise<void>;
    /**
     * A sink failure cannot be logged through the sink. It is printed unconditionally: if
     * diagnostics are not reaching storage, that is the one thing worth saying out loud in
     * every build.
     */
    private printSinkFailure;
    /** What the Settings viewer shows when the database never opened (ADR-12 §Bootstrap). */
    buffered(): readonly LogRecord[];
    /** Stops the pending timer. Tests and teardown only. */
    stop(): void;
}
/**
 * ADR-12: "Error objects are logged as name plus trimmed stack, never by interpolating a
 * thrown value into a message." The message line is dropped on purpose — a thrown error
 * in this app can carry a row id, a file path, or a value read off a form.
 *
 * A message can have lines of its own, and one can begin with "at ". So the message is taken out of
 * the stack first, and a line is kept only if it ends in a place in the code, as a frame does.
 */
export declare function errorFields(error: unknown): {
    errorName: string;
    stack: string;
};
/**
 * The reason a Tier 1 runtime gave for failing, with anything it quoted removed (founder,
 * 2026-09-28; ADR-12 §Redaction, amended the same day).
 *
 * **The one exception to "name plus trimmed stack", and why it is narrow.** A model runtime's
 * native error arrives with an empty JS stack, so name and stack say nothing: a question that
 * failed on the Galaxy M16 left `{"errorName":"Error","stack":""}` and no way to tell a grammar
 * dead end from a busy context. Its message is the only diagnosis there is. It is also free
 * text the app does not control, and a runtime can echo what it was given, which here is the
 * patient's sentence and figures from their record. So:
 *
 * - only `tier1.engine.failed` carries it, never a general error helper;
 * - anything inside quotes (straight, curly or backticks) is replaced by `"…"`, which is where
 *   echoed input sits in the messages these runtimes produce;
 * - it is cut at 160 characters, so a runtime that echoes a whole prompt unquoted still does
 *   not put it in the log.
 *
 * What remains possible is a runtime echoing a short unquoted fragment of the input. That is
 * the residual risk the founder accepted in exchange for a failure that says why.
 */
export declare function redactRuntimeReason(error: unknown): string;
/** `errorFields` plus the redacted runtime reason, for `tier1.engine.failed` only. */
export declare function runtimeErrorFields(error: unknown): {
    errorName: string;
    stack: string;
    runtimeReason: string;
};
