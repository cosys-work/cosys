import { cpSync, existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const STARTER = fileURLToPath(new URL('../starter', import.meta.url));

/** Copies the starter project into `folder`, which must be new or empty, and names it after that. */
export function copyStarter(folder) {
  if (existsSync(folder) && readdirSync(folder).length > 0) throw new Error(`${folder} is not empty`);
  cpSync(STARTER, folder, {
    recursive: true,
    filter: (path) => !relative(STARTER, path).split(/[\\/]/).includes('node_modules'),
  });
  // npm leaves a .gitignore out of what it publishes, so the starter carries it without the dot.
  renameSync(join(folder, 'gitignore'), join(folder, '.gitignore'));
  const manifest = join(folder, 'package.json');
  const name = basename(folder).toLowerCase().replaceAll(/[^a-z0-9-]+/g, '-').replaceAll(/^-+|-+$/g, '');
  const text = readFileSync(manifest, 'utf8');
  writeFileSync(manifest, text.replace('"name": "my-app"', `"name": "${name || 'my-app'}"`));
}
