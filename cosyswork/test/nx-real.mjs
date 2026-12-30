/**
 * The plugin with a real Nx, in a small repository made for it: `node test/nx-real.mjs [version] [manager]`, where
 * the version is the one this package installs unless another is named, such as `latest`, and the package manager is
 * npm, or pnpm, yarn or bun, which has to be installed. It needs npm's registry. `.github/workflows/cosyswork-nx.yml` runs it every week with the newest Nx.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { installOf, NX_VERSION, nxJson } from '../src/nx.mjs';

const [version = NX_VERSION, manager = 'npm'] = process.argv.slice(2);
const home = fileURLToPath(new URL('..', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'cosyswork-nx-'));
const env = { ...process.env, NX_DAEMON: 'false', NX_CACHE_DIRECTORY: join(root, '.nx/cache'), CI: 'true' };
const run = (command, ...args) => {
  const { status, stdout, stderr } = spawnSync(command, args, { cwd: root, encoding: 'utf8', env, shell: process.platform === 'win32' });
  return { status, said: `${stdout}${stderr}` };
};
const put = (path, text) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text, null, 2));
};

const nx = (...args) => run(process.platform === 'win32' ? 'node_modules\\.bin\\nx' : 'node_modules/.bin/nx', ...args);

/** Each step appends its name to a file outside the repository's inputs, so what ran is on record. */
const ledger = join(mkdtempSync(join(tmpdir(), 'cosyswork-ran-')), 'ran');
const ran = () => {
  const { status, said } = nx('check');
  assert.equal(status, 0, said);
  const names = readFileSync(ledger, 'utf8').split('\n').filter(Boolean).sort();
  writeFileSync(ledger, '');
  return names;
};
const note = (name) => `node -e "require('node:fs').appendFileSync(process.env.LEDGER, '${name}\\n')"`;
env.LEDGER = ledger;
writeFileSync(ledger, '');

try {
  const scripts = {
    check: ['lint', 'a', 'b', 'c', 'odd'].map((step) => `${manager} run ${step}`).join(' && '),
    lint: note('lint'),
    ...{
      npm: { a: 'npm test -w @t/a', b: 'npm test -w packages/b', c: 'npm test -w @t/c' },
      pnpm: { a: 'pnpm --filter @t/a test', b: 'pnpm --filter ./packages/b test', c: 'pnpm --filter @t/c test' },
      yarn: { a: 'yarn workspace @t/a test', b: 'yarn workspace @t/b test', c: 'yarn workspace @t/c test' },
      bun: { a: 'bun run --filter @t/a test', b: 'bun run --filter ./packages/b test', c: 'bun run --filter @t/c test' },
    }[manager],
    odd: note('odd'),
  };
  put('package.json', { name: 'made-up', private: true, workspaces: ['packages/*'], scripts });
  const workspace = (name, needs) => {
    put(`packages/${name}/package.json`, {
      name: `@t/${name}`, version: '1.0.0', scripts: { test: note(name) },
      dependencies: Object.fromEntries(needs.map((need) => [`@t/${need}`, manager === 'npm' ? '1.0.0' : 'workspace:*'])),
    });
    put(`packages/${name}/index.js`, `export const ${name} = 1;\n`);
  };
  workspace('a', []);
  workspace('b', ['a']);
  workspace('c', ['b']);
  put('docs/x.md', 'x\n');
  if (manager === 'pnpm') put('pnpm-workspace.yaml', 'packages:\n  - packages/*\n');
  if (manager === 'yarn') {
    put('.yarnrc.yml', 'nodeLinker: node-modules\nenableScripts: false\n');
    put('yarn.lock', '');
  }
  put('.gitignore', 'node_modules\n.nx/\n');
  const settings = nxJson(scripts, 'check');
  settings.plugins[0].options.reads = { lint: { paths: ['docs/'] } };
  put('nx.json', settings);

  const own = JSON.parse(readFileSync(join(home, 'package.json'), 'utf8')).version;
  const packed = `cosyswork-${own}.tgz`;
  assert.equal(run('npm', 'pack', home, '--pack-destination', root).status, 0);
  const self = manager === 'npm' ? `./${packed}` : `cosyswork@file:${join(root, packed)}`;
  const installed = run(manager, ...installOf(manager, self, { workspace: manager === 'pnpm', nx: version }));
  assert.equal(installed.status, 0, installed.said);
  for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@t.test', 'commit', '-qm', 'start']]) run('git', ...args);

  const all = ['a', 'b', 'c', 'lint', 'odd'];
  assert.deepEqual(ran(), all, 'the first run runs every step');
  assert.deepEqual(ran(), ['odd'], 'then only the step whose inputs are not known');
  appendFileSync(join(root, 'packages/b/index.js'), '// changed\n');
  assert.deepEqual(ran(), ['b', 'c', 'odd'], 'a change runs its workspace and what depends on it');
  appendFileSync(join(root, 'packages/a/index.js'), '// changed\n');
  assert.deepEqual(ran(), ['a', 'b', 'c', 'odd'], 'through another workspace too');
  appendFileSync(join(root, 'docs/x.md'), 'more\n');
  assert.deepEqual(ran(), ['lint', 'odd'], 'and a folder a step names');
  put('packages/a/package.json', { ...JSON.parse(readFileSync(join(root, 'packages/a/package.json'), 'utf8')), scripts: { test: 'exit 3' } });
  assert.notEqual(nx('check').status, 0, 'a failing step fails the run');
  assert.notEqual(nx('check').status, 0, 'and is not cached as passed');
  const { version: used } = JSON.parse(readFileSync(join(root, 'node_modules/nx/package.json'), 'utf8'));
  console.log(`nx ${used} with ${manager}: the steps run, are cached, and run again when what they read changes`);
} finally {
  rmSync(root, { recursive: true, force: true });
  rmSync(dirname(ledger), { recursive: true, force: true });
}
