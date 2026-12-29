import { cpSync, existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/** What building or installing leaves behind when someone works on a starter in this repository. */
const LEFTOVERS = ['node_modules', 'dist', 'target', 'gen', 'platforms', 'hooks', '.ns-vite-build', '.relay', 'package-lock.json'];

/** The part that only `--rx` brings. The files that name it have a line for it, or this. */
const RX = /ReactiveScript|@reactivescript\/|screens-rx/;
const RX_LINES = ['package.json', 'packages/ui/package.json', 'test/boundaries.test.ts', 'test/candidates.ts'];

/** Copies a starter into `folder`, which must be new or empty, and names it after that. */
export function copyStarter(folder, { ui = false, rx = false } = {}) {
  if (existsSync(folder) && readdirSync(folder).length > 0) throw new Error(`${folder} is not empty`);
  const starter = fileURLToPath(new URL(ui ? '../starter-ui' : '../starter', import.meta.url));
  cpSync(starter, folder, {
    recursive: true,
    filter: (path) => !relative(starter, path).split(/[\\/]/).some((part) => LEFTOVERS.includes(part) || (!rx && part === 'screens-rx')),
  });
  // npm leaves a .gitignore out of what it publishes, so the starter carries it without the dot.
  renameSync(join(folder, 'gitignore'), join(folder, '.gitignore'));
  const name = basename(folder).toLowerCase().replaceAll(/[^a-z0-9-]+/g, '-').replaceAll(/^-+|-+$/g, '') || 'my-app';
  const change = (file, from, to) => {
    const text = readFileSync(join(folder, file), 'utf8');
    if (!text.includes(from)) throw new Error(`the starter's ${file} has no ${from}`);
    writeFileSync(join(folder, file), text.replace(from, to));
  };
  change('package.json', '"name": "my-app"', `"name": "${name}"`);
  if (!ui) return;
  // Android takes only letters and digits here, and a letter first.
  const id = `com.example.${name.replaceAll('-', '').replace(/^(?=\d)/, 'app')}`;
  change('apps/desktop/src-tauri/tauri.conf.json', '"productName": "my-app"', `"productName": "${name}"`);
  change('apps/desktop/src-tauri/tauri.conf.json', 'com.example.myapp', id);
  change('apps/phone/nativescript.config.ts', 'com.example.myapp', id);
  if (rx) {
    // The TypeScript screens stay, as what the tests hold the others to.
    for (const app of ['desktop', 'phone']) change(`apps/${app}/src/main.tsx`, "'@app/ui/screens'", "'@app/ui/screens-rx'");
    return;
  }
  for (const file of RX_LINES) {
    const lines = readFileSync(join(folder, file), 'utf8').split('\n');
    writeFileSync(join(folder, file), lines.filter((line) => !RX.test(line)).join('\n'));
  }
  change('vitest.config.mts', ', /\\.rx$/', '');
  change('vitest.config.mts', ', /@reactivescript/', '');
}
