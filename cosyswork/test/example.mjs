/**
 * Installs the published libraries in an empty project, with this copy of the command line, then
 * typechecks and runs the example there, as a reader would. It needs the network, so `npm test`
 * leaves it out: run `npm run test:example`.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/cosyswork.mjs', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'cosyswork-example-'));
const example = '.claude/skills/cosyswork/example/run.mts';

function run(command, ...args) {
  const { status, error } = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (error) throw error;
  if (status !== 0) throw new Error(`${command} ${args[0]} ended with ${status}`);
}

try {
  writeFileSync(join(root, 'package.json'), '{"private":true}');
  run(process.execPath, cli, 'add', 'peer', 'qr', '--dir', '.claude/skills');
  run('npm', 'install', '--no-audit', '--no-fund', '-D', 'typescript', '@types/node');
  run('npx', 'tsc', '--noEmit', '--strict', '--noUncheckedIndexedAccess', '--allowImportingTsExtensions',
    '--module', 'esnext', '--moduleResolution', 'bundler', '--target', 'es2023', '--lib', 'es2023,dom',
    '--skipLibCheck', '--types', 'node', example);
  run(process.execPath, example); // plain Node, which runs the libraries' compiled copies
} finally {
  rmSync(root, { recursive: true, force: true });
}
