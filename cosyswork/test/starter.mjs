/**
 * Makes a project with `cosyswork new`, then typechecks it and runs its tests, as its owner would.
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
} finally {
  rmSync(root, { recursive: true, force: true });
}
