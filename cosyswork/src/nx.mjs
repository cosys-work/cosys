/**
 * An Nx plugin: a task for each step of a check script, cached when it is known what the step reads.
 *
 * A script such as `"check": "npm run lint && npm test -w a"` becomes one task per step, so that Nx runs
 * them side by side and skips a step that passed before on the same files.
 *
 * - A step that names workspaces (`npm test -w a`, `pnpm --filter a test`, `yarn workspace a test`) reads
 *   those workspaces, everything they depend on, and the `shared` files.
 * - `reads` says what else a step reads: `workspaces`, `paths` from the root (a folder ends in `/`), or
 *   `everything` in the repository.
 * - A step with neither is never cached. It runs each time, so a new step is not skipped by mistake.
 *
 * `cosyswork cache` writes the options to `nx.json`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { managerOf } from './project.mjs';

/** The latest Nx this plugin was tested with, and what `cosyswork cache` installs. */
export const NX_VERSION = '24.2.1';

/** What a package manager is given to install Nx and `self`, this package, at exact versions; `null` for one not known. */
export function installOf(manager, self, { workspace = false, nx = NX_VERSION } = {}) {
  const add = {
    npm: ['install', '--save-dev', '--save-exact'],
    // pnpm adds to the root of a workspace only when told so. From 11 it also fails when a package's install script was
    // not allowed to run. Nx's only prepares its daemon, so it is not needed.
    pnpm: ['add', '-D', '-E', ...(workspace ? ['-w'] : []), '--config.strictDepBuilds=false'],
    yarn: ['add', '-D', '-E'],
    bun: ['add', '-d', '-E'],
  }[manager];
  return add ? [...add, `nx@${nx}`, self] : null;
}

const RUN = /^(?:npm|pnpm|yarn|bun)(?: run)?(?: -s| --silent)? ([\w:.-]+)$/;
const NAMED = /(?:^|\s)(?:-w|--workspace|--filter|-F|yarn workspace)[ =](\S+)/g;

/**
 * The steps of a script, in order. A step whose own script is again nothing but such steps joined by `&&`
 * is opened into them. A script that is anything else has no steps.
 */
export function stepsOf(script, scripts = {}, seen = []) {
  const names = script.split('&&').map((part) => RUN.exec(part.trim())?.[1]);
  if (names.some((name) => name === undefined || !Object.hasOwn(scripts, name) || seen.includes(name))) return [];
  return names.flatMap((name) => {
    const inner = stepsOf(scripts[name], scripts, [...seen, name]);
    return inner.length > 0 ? inner : [name];
  });
}

/** The workspaces a command names, by package name or folder; `null` when one is a pattern. */
export function namedIn(script) {
  const named = [...script.matchAll(NAMED)].map(([, name]) => name.replace(/^["']|["']$/g, '').replace(/^\.\/|\/$/g, ''));
  return named.some((name) => /[*!{}[\]^]|\.\.\./.test(name)) ? null : [...new Set(named)];
}

/** What a step reads, as Nx's `inputs`, or `null` when that is not known. */
export function inputsOf(script, { workspaces = [], paths = [], everything = false } = {}, shared = [], nameOf = (w) => w) {
  if (everything) return ['{workspaceRoot}/**/*'];
  const named = namedIn(script);
  if (named === null) return null;
  const projects = [...named, ...workspaces].map(nameOf);
  if (projects.length === 0 && paths.length === 0) return null;
  return [
    ...(projects.length > 0
      ? [
          { projects, input: 'files' },
          { projects, dependencies: true, input: 'files' },
        ]
      : []),
    ...[...shared, ...paths].map((p) => `{workspaceRoot}/${p.endsWith('/') ? `${p}**/*` : p}`),
  ];
}

/** The tasks for a repository's `scripts`: one for each step, and one for each chain that runs them all. */
export function tasksOf(scripts, options = {}, { manager = 'npm', nameOf } = {}) {
  const { chains = ['check'], uncached = [], reads = {}, shared = [] } = options;
  const run = manager === 'npm' ? 'npm run -s' : `${manager} run`;
  const targets = {};
  for (const chain of chains) {
    if (!Object.hasOwn(scripts, chain)) continue;
    const steps = stepsOf(scripts[chain], scripts, [chain]);
    if (steps.length > 0) targets[chain] = { executor: 'nx:noop', dependsOn: steps, cache: false };
    for (const step of steps.length > 0 ? steps : [chain]) {
      const inputs = inputsOf(scripts[step], reads[step], shared, nameOf);
      const cache = inputs !== null && !uncached.includes(step);
      targets[step] = {
        command: `${run} ${step}`,
        cache,
        ...(cache && { inputs: [...inputs, { runtime: 'node --version' }], outputs: [] }),
      };
    }
  }
  return targets;
}

export const createNodes = [
  'package.json',
  (files, options, { workspaceRoot }) => {
    const manifest = (folder) => join(workspaceRoot, folder, 'package.json');
    const read = (folder) => JSON.parse(readFileSync(manifest(folder), 'utf8'));
    const nameOf = (workspace) => (existsSync(manifest(workspace)) ? read(workspace).name : workspace);
    const targets = tasksOf(read('.').scripts ?? {}, options, { manager: managerOf(workspaceRoot), nameOf });
    return files.map((file) => [file, { projects: { '.': { targets } } }]);
  },
];

/** The files that change what any step does: the manifest, the lockfile, Nx's own settings. */
const SHARED = ['package.json', 'nx.json', 'package-lock.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'yarn.lock', 'bun.lock', 'tsconfig*.json'];

/**
 * `nx.json` with this plugin in it, for the check script `chain`. A new one keeps the cache on this
 * machine: no Nx Cloud, no analytics. In one that exists, only this plugin and its named input are added.
 */
export function nxJson(scripts, chain, existing = null) {
  const steps = stepsOf(scripts[chain], scripts, [chain]);
  const alone = (steps.length > 0 ? steps : [chain]).filter((step) => namedIn(scripts[step])?.length === 0);
  const plugin = {
    plugin: 'cosyswork/nx',
    options: { chains: [chain], uncached: [], shared: SHARED, reads: Object.fromEntries(alone.map((step) => [step, { everything: true }])) },
  };
  const base = existing ?? {
    $schema: './node_modules/nx/schemas/nx-schema.json',
    neverConnectToCloud: true,
    analytics: false,
  };
  return {
    ...base,
    namedInputs: { ...base.namedInputs, files: ['{projectRoot}/**/*'] },
    plugins: [...(base.plugins ?? []), plugin],
  };
}

export const hasPlugin = (json) => (json.plugins ?? []).some((p) => (p.plugin ?? p) === 'cosyswork/nx');
