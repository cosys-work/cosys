import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null);

/** What the lockfile says the project installs with; Deno only where there is no package.json. */
export function managerOf(root) {
  const has = (...names) => names.some((name) => existsSync(join(root, name)));
  if (!has('package.json') && has('deno.json', 'deno.jsonc')) return 'deno';
  if (has('pnpm-lock.yaml')) return 'pnpm';
  if (has('yarn.lock')) return 'yarn';
  if (has('bun.lock', 'bun.lockb')) return 'bun';
  return 'npm';
}

/** The package manager whose `npx`, `pnpm dlx`, `yarn dlx` or `bunx` started this command, if it says so. */
export function runnerOf(env = process.env) {
  const name = /^(npm|pnpm|yarn|bun)\//.exec(env.npm_config_user_agent ?? '')?.[1];
  return name ?? null;
}

/**
 * The commands that add `names`: from JSR for Deno, from npm for everything else. JSR's npm mirror is
 * not offered: npm 12 refuses its packages unless it is told to allow remote ones.
 */
export function installCommands(manager, names) {
  if (names.length === 0) return [];
  if (manager === 'deno') return [['deno', 'add', ...names.map((n) => `jsr:${n}`)]];
  return [[manager, manager === 'npm' ? 'install' : 'add', ...names]];
}

/** The version of every @cosys package a deno.lock pins, siblings included. */
export function denoVersions(root) {
  const lock = JSON.parse(read(join(root, 'deno.lock')) ?? '{}');
  return new Map(
    Object.keys(lock.jsr ?? {})
      .map((key) => /^(@cosys\/[^@]+)@(.+)$/.exec(key))
      .filter(Boolean)
      .map(([, name, version]) => [name, version]),
  );
}

/** The crates a Cargo.toml names, in any of its dependency tables. */
export function crateNames(root) {
  const text = read(join(root, 'Cargo.toml')) ?? '';
  const names = new Set();
  let inTable = false;
  for (const line of text.split('\n')) {
    const table = /^\s*\[(.+)\]/.exec(line)?.[1];
    if (table !== undefined) {
      const one = /dependencies\.([\w-]+)$/.exec(table)?.[1];
      if (one) names.add(one);
      inTable = /dependencies$/.test(table);
    } else if (inTable) {
      const name = /^\s*([\w-]+)\s*[.=]/.exec(line)?.[1];
      if (name) names.add(name);
    }
  }
  return names;
}
