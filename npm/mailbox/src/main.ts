#!/usr/bin/env node
/**
 * Runs the mailbox service from its environment.
 *
 * | variable | what it is | default |
 * | --- | --- | --- |
 * | `MAILBOX_COUCH_URL` | CouchDB, as the service reaches it | required |
 * | `MAILBOX_COUCH_AUTH` | its administrator, `user:password` | required |
 * | `MAILBOX_SIGNING_KEY` | path to the ES256 private key, PEM | required |
 * | `MAILBOX_KEY_ID` | the name CouchDB knows that key by | `mailbox` |
 * | `MAILBOX_STAMPING_KEY` | path to the 32-byte Ed25519 seed frames' digests are stamped with, hex | none: no stamps |
 * | `MAILBOX_PORT` | the port to listen on | 8787 |
 * | `MAILBOX_CORS_ORIGINS` | web origins a browser may call from, comma-separated | none |
 * | `MAILBOX_TRUSTED_PROXIES` | addresses or ranges whose `X-Forwarded-For` is believed | none |
 * | `MAILBOX_SWEEP_HOURS` | hours between sweeps of uncollected frames, or 0 for none | 6 |
 *
 * @module
 */

import { Buffer } from 'node:buffer';
import { readFileSync, realpathSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { readTrustedProxies } from './address.ts';
import { createMailboxService, type MailboxServiceOptions } from './service.ts';

/** The settings read from an environment. */
export interface MailboxConfig {
  readonly service: MailboxServiceOptions;
  readonly port: number;
  readonly corsOrigins: readonly string[];
  readonly sweepMs: number;
}

/** A server's address without the slashes at its end. A loop, as `/\/+$/` is slow on a long run of them. */
function withoutTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === '/') end -= 1;
  return url.slice(0, end);
}

/**
 * Reads the settings, or throws an error that names every one that is missing or wrong. The error
 * never holds a setting's value.
 */
export function readConfig(env: Readonly<Record<string, string | undefined>>): MailboxConfig {
  const problems: string[] = [];
  const need = (name: string): string => {
    const value = env[name]?.trim() ?? '';
    if (value === '') problems.push(`${name} is not set`);
    return value;
  };
  const number = (name: string, fallback: number, most: number): number => {
    const value = Number(env[name] ?? fallback);
    if (!(value >= 0 && value <= most)) problems.push(`${name} is not a number from 0 to ${most}`);
    return value;
  };
  // An error's own message can repeat the value it was given, and someone may have set the key itself
  // where its path belongs. So `problem` says what is wrong, and the message is never used.
  const read = <T>(work: () => T, fallback: T, problem: (code: string) => string): T => {
    try {
      return work();
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      problems.push(problem(typeof code === 'string' ? ` (${code})` : ''));
      return fallback;
    }
  };

  const couchUrl = withoutTrailingSlashes(need('MAILBOX_COUCH_URL'));
  const couchAuth = need('MAILBOX_COUCH_AUTH');
  const keyFile = need('MAILBOX_SIGNING_KEY');
  const signingKeyPem =
    keyFile === ''
      ? ''
      : read(
          () => readFileSync(keyFile, 'utf8'),
          '',
          (code) => `MAILBOX_SIGNING_KEY is not the path of a file this service can read${code}`,
        );
  const stampingFile = env.MAILBOX_STAMPING_KEY?.trim() ?? '';
  const stampingSeed =
    stampingFile === ''
      ? undefined
      : read(
          () => {
            const hex = readFileSync(stampingFile, 'utf8').trim();
            if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('not a seed');
            return Uint8Array.from(Buffer.from(hex, 'hex'));
          },
          undefined,
          (code) => `MAILBOX_STAMPING_KEY is not the path of a file holding a 32-byte seed in hex${code}`,
        );
  const trustedProxies = read(
    () => readTrustedProxies(env.MAILBOX_TRUSTED_PROXIES),
    new Set(),
    () => 'MAILBOX_TRUSTED_PROXIES has an entry that is not an address or a range',
  );
  const port = number('MAILBOX_PORT', 8787, 65_535);
  const sweepMs = number('MAILBOX_SWEEP_HOURS', 6, 24 * 24) * 60 * 60 * 1000;
  if (problems.length > 0)
    throw new Error(`the mailbox service will not start:\n- ${problems.join('\n- ')}`);
  return {
    service: {
      couchUrl,
      couchAuth,
      signingKeyPem,
      keyId: env.MAILBOX_KEY_ID ?? 'mailbox',
      trustedProxies,
      ...(stampingSeed === undefined ? {} : { stampingSeed }),
    },
    port,
    corsOrigins: (env.MAILBOX_CORS_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin !== ''),
    sweepMs,
  };
}

/** Starts the service and its sweep. */
export function start(config: MailboxConfig): void {
  const service = createMailboxService(config.service);
  const server = service.listen(config.port, { corsOrigins: config.corsOrigins });
  server.on('listening', () => console.log(`mailbox service on port ${config.port}`));
  if (config.sweepMs > 0) {
    const sweep = (): void => {
      service.sweep().then(
        ({ swept }) => console.log(`swept ${swept} uncollected frames`),
        () => console.error('the sweep could not reach CouchDB'),
      );
    };
    setInterval(sweep, config.sweepMs);
  }
}

/** Whether this file was started, and not imported. Node before 24.2 does not say it itself. */
function isProgram(): boolean {
  const { main } = import.meta as { main?: boolean };
  if (main !== undefined) return main;
  const started = process.argv[1];
  return started !== undefined && realpathSync(started) === fileURLToPath(import.meta.url);
}

if (isProgram()) {
  try {
    start(readConfig(process.env));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
