/**
 * The Flight sidecar's addon door (ADR-0010 amendment of 2026-12-15, issue #852 step 4): the
 * vt CLI loads `native/flight`'s addon and parks on `flight serve`, the server itself living
 * in `native/flight-core`. Built with `npm run flight-addon -w vt`; `loadFlightAddon` is null
 * where it is not built, and the CLI refuses to serve then. The token travels from the
 * operator's 0600 file to the addon and is never printed.
 *
 * @module
 */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** What the loaded addon exports: the function that starts the Flight SQL server. */
export interface FlightAddon {
  /** Starts the sidecar over `dir` on `port` (0 = OS-assigned); resolves to the ready line. */
  flightServe(dir: string, port: number, tokenHex: string): Promise<string>;
}

/**
 * Where the addon is looked for when `VT_FLIGHT_ADDON` is unset: `native/flight.node` beside `src/`.
 * Deno runs a package from JSR by its web address, with no folder of its own; there it is
 * `native/flight.node` in the directory the program was started from.
 */
export const DEFAULT_ADDON: string = import.meta.url.startsWith('file:')
  ? join(dirname(fileURLToPath(import.meta.url)), '..', 'native', 'flight.node')
  : resolve('native', 'flight.node');

/**
 * The addon built for this platform, from the `@cosys/arrow-flight-<platform>-<arch>` package npm installs
 * beside this one, or null where there is none. Deno from JSR looks from the working directory.
 */
function prebuilt(): string | null {
  const from = import.meta.url.startsWith('file:')
    ? import.meta.url
    : pathToFileURL(resolve('_')).href;
  try {
    return createRequire(from).resolve(`@cosys/arrow-flight-${process.platform}-${process.arch}`);
  } catch {
    return null;
  }
}

/**
 * The Flight addon at `env.VT_FLIGHT_ADDON`, else a build at `DEFAULT_ADDON`,
 * else the one npm installed for this platform. Null when there is none.
 */
export function loadFlightAddon(
  env: Readonly<Record<string, string | undefined>> = process.env,
): FlightAddon | null {
  const named = env['VT_FLIGHT_ADDON'];
  const path = named || (existsSync(DEFAULT_ADDON) ? DEFAULT_ADDON : prebuilt());
  if (path === null || !existsSync(path)) return null;
  return createRequire(resolve(path))(resolve(path)) as FlightAddon;
}
