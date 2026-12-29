/**
 * Makes a project with each starter, then typechecks it and runs its tests, as its owner would. For the
 * one with screens it also builds the page and the phone's bundle. The apps themselves need Rust and a phone.
 * It needs the network, so `npm test` leaves it out: run `npm run test:starter`.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/cosyswork.mjs', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'cosyswork-starter-'));

function run(cwd, command, ...args) {
  const { status, error } = spawnSync(command, args, { cwd, stdio: 'inherit' });
  if (error) throw error;
  if (status !== 0) throw new Error(`${command} ${args.join(' ')} ended with ${status}`);
}

try {
  run(root, process.execPath, cli, 'new', 'my-app');
  run(join(root, 'my-app'), 'npm', 'run', 'typecheck');
  run(join(root, 'my-app'), 'npm', 'test');
  for (const [name, ...options] of [['my-screens', '--ui'], ['my-rx-screens', '--ui', '--rx']]) {
    run(root, process.execPath, cli, 'new', name, ...options);
    for (const script of ['typecheck', 'test', 'build:web', 'bundle:android', 'bundle:ios'])
      run(join(root, name), 'npm', 'run', script);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
