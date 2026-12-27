/**
 * Crash capture: {@link installCrashHandlers} routes uncaught errors and unhandled rejections
 * into a {@link Logger}.
 *
 * ADR-12: "Crash capture hooks RN's global error handler and unhandled rejections
 * through the same typed API." Same API means the same three fields reach `app_log`: a
 * crash is not a licence to log a thrown value.
 *
 * Both hooks are optional at runtime. `ErrorUtils` is a React Native global that does not
 * exist in Node, and `unhandledrejection` is a DOM-style event Hermes provides and Node
 * does not; each is installed only where it exists, and the previous handler is always
 * called so this never swallows a crash the platform was going to report.
 *
 * @module
 */
import { type Logger } from './logger.js';
import type { CoreLogFields } from './types.js';
/**
 * Installs both hooks. Returns a function that removes them again — used by tests, and by
 * anything that needs a clean teardown; production installs once at startup and never
 * uninstalls.
 */
export declare function installCrashHandlers<F extends CoreLogFields>(logger: Logger<F>): () => void;
