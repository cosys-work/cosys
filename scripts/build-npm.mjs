#!/usr/bin/env node
// `node scripts/build-npm.mjs [--version x.y.z] [--check]`
//
// Writes the npm copies under `npm/` from the sources under `packages/`, for the packages that
// `npm/publish-order.json` lists. The other packages carry native addons and are staged by
// `scripts/stage-npm.mjs`.
//
// - `src/` is the package's own, with one difference: a relative import does not name its extension,
//   so React Native's Metro can choose `entropy.native.ts` over `entropy.ts`. `mailbox` keeps the
//   extensions, since Node runs its sources as they are.
// - `dist/` is `src/` compiled (`scripts/compile-package.mjs`), for Node.js and Bun.
// - `npm/<folder>/package.json` is written by hand. Only its version and the versions of the other
//   @cosys packages in it are set here, from `packages/<folder>/deno.json`.
//
// `--version` first gives every package in the list that version. `--check` writes nothing and
// fails when `npm/` is not what the sources give.
//
// It needs the packages' dependencies, with the TypeScript the copies are compiled with:
//   npm install --no-save --no-package-lock --ignore-scripts typescript@6.0.3 @types/node@24 \
//     zod@4 @noble/ciphers@2.4.0 @noble/curves@2.4.0 @noble/hashes@2.4.0 shamir-secret-sharing@0.0.4
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { compile } from './compile-package.mjs';

const root = resolve(import.meta.dirname, '..');
const { values } = parseArgs({
  options: { version: { type: 'string' }, check: { type: 'boolean' } },
});
if (values.version !== undefined && (values.check || !/^\d+\.\d+\.\d+$/.test(values.version))) {
  console.error('build-npm: --version is x.y.z, and does not go with --check');
  process.exit(1);
}

const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const write = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const ORDER = read(join(root, 'npm/publish-order.json'));
const KEEPS_EXTENSIONS = new Set(['mailbox']);
const SPECIFIER = /((?:from|import)\s*\(?\s*)(['"])(\.{1,2}\/[^'"]+?)(\/index)?\.ts\2/g;

/** Every file under a folder, relative to it, sorted. */
const filesUnder = (dir) =>
  readdirSync(dir, { recursive: true })
    .map((name) => String(name).split('\\').join('/'))
    .filter((name) => statSync(join(dir, name)).isFile())
    .sort();

if (values.version !== undefined)
  for (const folder of ORDER) {
    const path = join(root, 'packages', folder, 'deno.json');
    write(path, { ...read(path), version: values.version });
  }

const out = mkdtempSync(join(tmpdir(), 'cosys-npm-'));
const problems = [];
try {
  const versions = new Map(
    ORDER.map((folder) => {
      const { name, version } = read(join(root, 'packages', folder, 'deno.json'));
      return [name, version];
    }),
  );
  const siblings = new Map();
  for (const folder of ORDER) {
    const source = join(root, 'packages', folder);
    const target = join(out, folder);
    for (const name of ['src', 'skills', 'tutorial', 'vendor', 'README.md', 'LICENSE', 'CHANGELOG.md'])
      if (existsSync(join(source, name)))
        cpSync(join(source, name), join(target, name), { recursive: true });

    if (!KEEPS_EXTENSIONS.has(folder))
      for (const name of filesUnder(join(target, 'src')).filter((file) => file.endsWith('.ts'))) {
        const path = join(target, 'src', name);
        const text = readFileSync(path, 'utf8');
        const next = text.replace(SPECIFIER, (_, head, quote, at) => head + quote + at + quote);
        if (next !== text) writeFileSync(path, next);
      }

    const manifest = read(join(root, 'npm', folder, 'package.json'));
    manifest.version = versions.get(manifest.name);
    for (const name of Object.keys(manifest.dependencies ?? {}))
      if (versions.has(name)) manifest.dependencies[name] = versions.get(name);
    write(join(target, 'package.json'), manifest);

    compile(target, { siblings, modules: join(root, 'node_modules') });
    siblings.set(manifest.name, target);

    const built = filesUnder(target);
    const at = join(root, 'npm', folder);
    if (values.check) {
      const held = new Set(filesUnder(at));
      for (const name of built) {
        if (!held.delete(name)) problems.push(`npm/${folder}/${name} is missing`);
        else if (!readFileSync(join(target, name)).equals(readFileSync(join(at, name))))
          problems.push(`npm/${folder}/${name} is out of date`);
      }
      for (const name of held) problems.push(`npm/${folder}/${name} has no source`);
    } else {
      rmSync(at, { recursive: true, force: true });
      cpSync(target, at, { recursive: true });
    }
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}

if (problems.length > 0) {
  console.error(`✗ npm: ${problems.length} file(s) differ from what packages/ gives`);
  for (const problem of problems.slice(0, 40)) console.error(`  ${problem}`);
  console.error('  `node scripts/build-npm.mjs` writes them; edit packages/, never npm/');
  process.exit(1);
}
console.log(`✓ npm: ${ORDER.length} packages ${values.check ? 'match' : 'written from'} packages/`);
