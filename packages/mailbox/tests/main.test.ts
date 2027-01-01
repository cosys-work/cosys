import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { readConfig } from '../src/main.ts';

const pem = (type: 'ec' | 'rsa'): string =>
  (type === 'ec'
    ? generateKeyPairSync('ec', { namedCurve: 'P-256' })
    : generateKeyPairSync('rsa', { modulusLength: 4096 })
  ).privateKey
    .export({ type: 'pkcs8', format: 'pem' })
    .toString();

const env = {
  MAILBOX_COUCH_URL: 'http://127.0.0.1:5984',
  MAILBOX_COUCH_AUTH: 'admin:couch-password',
};

const refusal = (settings: Record<string, string>): string => {
  try {
    readConfig({ ...env, ...settings });
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the settings were taken');
};

/** The lines of a key that are the key, without its header and footer. */
const secretLines = (key: string): string[] => key.trim().split('\n').slice(1, -1);

describe('a refused setting is named, and its value is not repeated', () => {
  it.each([
    ['an EC key', pem('ec')],
    ['an RSA key, too long for a path', pem('rsa')],
    ['a key on one line', pem('ec').replaceAll('\n', '\\n')],
    ['a key with a null byte', `${pem('ec')}\0x`],
  ])('MAILBOX_SIGNING_KEY set to %s', (_, key) => {
    const message = refusal({ MAILBOX_SIGNING_KEY: key });
    expect(message).toContain('MAILBOX_SIGNING_KEY is not the path of a file');
    expect(message).not.toContain('PRIVATE KEY');
    for (const line of secretLines(key)) expect(message).not.toContain(line);
  });

  it('MAILBOX_TRUSTED_PROXIES', () => {
    const message = refusal({ MAILBOX_TRUSTED_PROXIES: '10.0.0.1,not-an-address' });
    expect(message).toContain('MAILBOX_TRUSTED_PROXIES');
    expect(message).not.toContain('not-an-address');
  });

  it('nor does the program print the key', () => {
    const key = pem('ec');
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../src/main.ts', import.meta.url))],
      { encoding: 'utf8', env: { ...env, PATH: process.env.PATH, MAILBOX_SIGNING_KEY: key } },
    );
    expect(status).toBe(1);
    expect(stderr).toContain('MAILBOX_SIGNING_KEY');
    for (const line of secretLines(key)) expect(stdout + stderr).not.toContain(line);
  });
});

it('reads the key from its path', () => {
  const folder = mkdtempSync(join(tmpdir(), 'mailbox-'));
  try {
    const file = join(folder, 'key.pem');
    const key = pem('ec');
    writeFileSync(file, key);
    expect(readConfig({ ...env, MAILBOX_SIGNING_KEY: file }).service.signingKeyPem).toBe(key);
  } finally {
    rmSync(folder, { recursive: true });
  }
});
