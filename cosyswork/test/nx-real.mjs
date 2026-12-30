/**
 * The plugin with a real Nx, in a small repository made for it: `node test/nx-real.mjs [version]`, where
 * the version is the one this package installs unless another is named, such as `latest`. It needs npm's
 * registry. `.github/workflows/cosyswork-nx.yml` runs it every week with the newest Nx.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { NX_VERSION, nxJson } from '../src/nx.mjs';

const version = process.argv[2] ?? NX_VERSION;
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

/** Each step appends its name to a file outside the repository's inputs, so what ran is on record. */
const ledger = join(mkdtempSync(join(tmpdir(), 'cosyswork-ran-')), 'ran');
const ran = () => {
  const { status, said } = run('npx', 'nx', 'check');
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
    check: 'npm run lint && npm run a && npm run b && npm run c && npm run odd',
    lint: note('lint'),
    a: 'npm test -w @t/a',
    b: 'npm test -w packages/b',
    c: 'npm test -w @t/c',
    odd: note('odd'),
  };
  put('package.json', { name: 'made-up', private: true, workspaces: ['packages/*'], scripts });
  const workspace = (name, needs) => {
    put(`packages/${name}/package.json`, {
      name: `@t/${name}`, version: '1.0.0', scripts: { test: note(name) },
      dependencies: Object.fromEntries(needs.map((need) => [`@t/${need}`, '1.0.0'])),
    });
    put(`packages/${name}/index.js`, `export const ${name} = 1;\n`);
  };
  workspace('a', []);
  workspace('b', ['a']);
  workspace('c', ['b']);
  put('docs/x.md', 'x\n');
  put('.gitignore', 'node_modules\n.nx/\n');
  const settings = nxJson(scripts, 'check');
  settings.plugins[0].options.reads = { lint: { paths: ['docs/'] } };
  put('nx.json', settings);

  const own = JSON.parse(readFileSync(join(home, 'package.json'), 'utf8')).version;
  const packed = `cosyswork-${own}.tgz`;
  assert.equal(run('npm', 'pack', home, '--pack-destination', root).status, 0);
  const installed = run('npm', 'install', '--save-dev', '--save-exact', '--no-audit', '--no-fund', `nx@${version}`, `./${packed}`);
  assert.equal(installed.status, 0, installed.said);
  rmSync(join(root, packed));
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
  assert.notEqual(run('npx', 'nx', 'check').status, 0, 'a failing step fails the run');
  assert.notEqual(run('npx', 'nx', 'check').status, 0, 'and is not cached as passed');
  const { version: used } = JSON.parse(readFileSync(join(root, 'node_modules/nx/package.json'), 'utf8'));
  console.log(`nx ${used}: the steps run, are cached, and run again when what they read changes`);
} finally {
  rmSync(root, { recursive: true, force: true });
  rmSync(dirname(ledger), { recursive: true, force: true });
}
