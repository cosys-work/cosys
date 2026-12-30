import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { hasPlugin, inputsOf, installOf, NX_VERSION, namedIn, nxJson, stepsOf, tasksOf } from '../src/nx.mjs';

const scripts = {
  check: 'npm run lint && npm run tests',
  lint: 'eslint .',
  tests: 'npm run a && npm run b',
  a: 'npm test -w a',
  b: 'npm test --workspace packages/b',
};

test('a script of steps opens into them, and anything else is one step', () => {
  assert.deepEqual(stepsOf(scripts.check, scripts), ['lint', 'a', 'b']);
  assert.deepEqual(stepsOf('pnpm lint && yarn run a', scripts), ['lint', 'a']);
  for (const script of ['npm install', 'npm run lint && tsc', 'npm run lint; npm run a', 'npm run a -w b'])
    assert.deepEqual(stepsOf(script, scripts), [], script);
  assert.deepEqual(stepsOf('npm run loop', { loop: 'npm run loop' }), ['loop']);
});

test('the workspaces a command names, in each package manager', () => {
  assert.deepEqual(namedIn('npm test -w @x/a && npm test --workspace=packages/b/'), ['@x/a', 'packages/b']);
  assert.deepEqual(namedIn('pnpm --filter ./packages/a test'), ['packages/a']);
  assert.deepEqual(namedIn('yarn workspace a run test'), ['a']);
  assert.deepEqual(namedIn('eslint .'), []);
  for (const pattern of ['pnpm --filter "./packages/*" test', 'pnpm --filter a... test', 'pnpm --filter !a test'])
    assert.equal(namedIn(pattern), null, pattern);
});

test('a step is cached only when what it reads is known', () => {
  const tasks = tasksOf(scripts, { reads: { lint: { everything: true } }, uncached: ['b'] });
  assert.deepEqual(tasks.check, { executor: 'nx:noop', dependsOn: ['lint', 'a', 'b'], cache: false });
  assert.deepEqual([tasks.lint.cache, tasks.a.cache, tasks.b.cache], [true, true, false]);
  assert.equal(tasksOf(scripts).lint.cache, false);
  assert.equal(inputsOf('pnpm --filter "./packages/*" test', { paths: ['docs/'] }), null);
  assert.deepEqual(inputsOf('x', { paths: ['docs/', 'a.md'] }, ['package.json']), [
    '{workspaceRoot}/package.json',
    '{workspaceRoot}/docs/**/*',
    '{workspaceRoot}/a.md',
  ]);
  assert.equal(tasksOf(scripts, {}, { manager: 'pnpm' }).a.command, 'pnpm run a');
});

test('the workflow tests the Nx that is installed', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/cosyswork-nx.yml', import.meta.url), 'utf8');
  assert(workflow.includes(`|| '${NX_VERSION}'`));
  assert.equal(installOf('deno', 'x'), null);
  assert(installOf('pnpm', 'x', { workspace: true }).includes('-w') && !installOf('pnpm', 'x').includes('-w'));
});

test('a new nx.json sends nothing anywhere, and one that exists keeps what it says', () => {
  const made = nxJson(scripts, 'check');
  assert.equal(made.neverConnectToCloud, true);
  assert.equal(made.analytics, false);
  assert.deepEqual(made.plugins[0].options.reads, { lint: { everything: true } });
  const kept = nxJson(scripts, 'check', { nxCloudId: 'mine', plugins: ['@nx/vite'], namedInputs: { own: ['x'] } });
  assert.equal(kept.nxCloudId, 'mine');
  assert.equal(kept.neverConnectToCloud, undefined);
  assert.deepEqual(Object.keys(kept.namedInputs), ['own', 'files']);
  assert(hasPlugin(kept) && kept.plugins[0] === '@nx/vite' && !hasPlugin({ plugins: ['@nx/vite'] }));
});

test('the command shows what it would do, and names the scripts when it cannot choose', () => {
  const root = mkdtempSync(join(tmpdir(), 'cosyswork-nx-'));
  const run = (...args) =>
    spawnSync(process.execPath, [fileURLToPath(new URL('../bin/cosyswork.mjs', import.meta.url)), 'cache', ...args], { cwd: root, encoding: 'utf8' });
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  try {
    assert.match(run().stderr, /no package\.json here/);
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { build: 'x' } }));
    assert.match(run().stderr, /one of: build/);
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts }));
    const shown = run('--dry-run').stdout;
    assert.match(shown, new RegExp(`npm install --save-dev --save-exact nx@\\S+ cosyswork@${version}`));
    assert.match(shown, /"plugin": "cosyswork\/nx"/);
    writeFileSync(join(root, 'nx.json'), JSON.stringify(nxJson(scripts, 'check')));
    assert.match(run().stdout, /already/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
