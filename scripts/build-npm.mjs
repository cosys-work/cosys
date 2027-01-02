#!/usr/bin/env node
// `node scripts/build-npm.mjs [--version x.y.z [--package <name>,…]] [--check]`
//
// Writes the npm copies under `npm/` from the sources under `packages/`, for the packages that
// `npm/publish-order.json` lists. The other packages carry native addons and are staged by
// `scripts/stage-npm.mjs`.
//
// - `src/` is the package's own, with one difference: a relative import does not name its extension,
//   so React Native's Metro can choose `entropy.native.ts` over `entropy.ts`. `mailbox` keeps the
//   extensions, since Node runs its sources as they are.
// - `dist/` is `src/` compiled (`scripts/compile-package.mjs`), for Node.js and Bun.
// - `npm/<folder>/package.json` is written by hand. Only its version is set here, from
//   `packages/<folder>/deno.json`, and, in a release, the versions of the other @cosys packages in it.
//
// `--version` starts a release. With `--package peer` (or `peer,posts`) it gives that version to those
// packages alone. Without it, or with `crypto` or `record` among them, every package gets it.
// `lib/versions.mjs` has the rules, and says which others go along. It refuses a release that leaves
// out a package the released ones use and that has changed since its own last version.
//
// `--check` writes nothing and fails when `npm/` is not what the sources give, or when a package asks
// for a version of another that is not the one here.
//
// It needs the packages' dependencies, with the TypeScript the copies are compiled with:
//   npm install --no-save --no-package-lock --ignore-scripts typescript@6.0.3 @types/node@24 \
//     zod@4 @noble/ciphers@2.4.0 @noble/curves@2.4.0 @noble/hashes@2.4.0 shamir-secret-sharing@0.0.4 \
//     drizzle-orm@0.45.2
import { execFileSync } from 'node:child_process';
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
import { pins, planRelease, rangeFor, rangeProblems } from './lib/versions.mjs';

const root = resolve(import.meta.dirname, '..');
const { values } = parseArgs({
  options: { version: { type: 'string' }, package: { type: 'string' }, check: { type: 'boolean' } },
});
const stop = (why) => {
  console.error(`build-npm: ${why}`);
  process.exit(1);
};
if (values.version !== undefined && (values.check || !/^\d+\.\d+\.\d+$/.test(values.version)))
  stop('--version is x.y.z, and does not go with --check');
if (values.package !== undefined && values.version === undefined) stop('--package needs --version');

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

/** Each package here by name: its folder, its version, and the @cosys packages it asks for. */
const packages = new Map(
  ORDER.map((folder) => {
    const { name, version } = read(join(root, 'packages', folder, 'deno.json'));
    const { dependencies = {} } = read(join(root, 'npm', folder, 'package.json'));
    const needs = Object.fromEntries(Object.entries(dependencies).filter(([other]) => other.startsWith('@cosys/')));
    return [name, { folder, version, needs }];
  }),
);

/** Whether a package's sources differ from those its version was given to. */
function changedSinceItsVersion({ folder, version }) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const manifest = `packages/${folder}/deno.json`;
  const at = git('log', '-1', '--format=%H', '-G"version":', '--', manifest);
  // A version given in this working tree and not committed yet is of the sources as they are.
  if (JSON.parse(git('show', `${at}:${manifest}`)).version !== version) return false;
  return git('diff', '--name-only', at, '--', `packages/${folder}/src`) !== '';
}

if (values.version !== undefined) {
  const names = (values.package ?? '')
    .split(',')
    .filter((name) => name !== '')
    .map((name) => (name.startsWith('@') ? name : `@cosys/${name}`));
  let plan;
  try {
    plan = planRelease(packages, names, values.version);
  } catch (error) {
    stop(error.message);
  }
  const used = new Set([...plan.keys()].flatMap((name) => Object.keys(packages.get(name).needs)));
  const left = [...used].filter((name) => !plan.has(name));
  if (left.length > 0 && execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: root, encoding: 'utf8' }).trim() === 'true')
    stop('this clone has no history to tell what changed; run git fetch --unshallow');
  const changed = left.filter((name) => changedSinceItsVersion(packages.get(name)));
  if (changed.length > 0)
    stop(`${changed.join(', ')} changed since the last release, and what you release uses it; name it in --package too`);

  for (const [name, version] of plan) {
    const entry = packages.get(name);
    const path = join(root, 'packages', entry.folder, 'deno.json');
    write(path, { ...read(path), version });
    entry.version = version;
  }
  // After the versions: a package asks for its siblings as they are in this release.
  for (const name of plan.keys()) {
    const { needs } = packages.get(name);
    for (const other of Object.keys(needs)) needs[other] = rangeFor(other, packages.get(other).version, name);
    // JSR would write a range for a sibling, unless the package's own imports name a version.
    const pinned = Object.keys(needs).filter((other) => pins(name, other));
    if (pinned.length === 0) continue;
    const path = join(root, 'packages', packages.get(name).folder, 'deno.json');
    const manifest = read(path);
    for (const other of pinned) manifest.imports = { ...manifest.imports, [other]: `jsr:${other}@${needs[other]}` };
    write(path, manifest);
  }
  console.log([...plan].map(([name, version]) => `  ${name} ${version}`).join('\n'));
}

const out = mkdtempSync(join(tmpdir(), 'cosys-npm-'));
const problems = rangeProblems(packages);
for (const [name, { folder, needs }] of packages)
  for (const other of Object.keys(needs).filter((each) => pins(name, each))) {
    const asks = read(join(root, 'packages', folder, 'deno.json')).imports?.[other];
    if (asks !== `jsr:${other}@${needs[other]}`)
      problems.push(`${name} names ${other} ${needs[other]} on npm, and ${asks ?? 'a range'} on JSR`);
  }
try {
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
    const { version, needs } = packages.get(manifest.name);
    manifest.version = version;
    if (manifest.dependencies) Object.assign(manifest.dependencies, needs);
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
  console.error(`✗ npm: ${problems.length} problem(s)`);
  for (const problem of problems.slice(0, 40)) console.error(`  ${problem}`);
  console.error('  `node scripts/build-npm.mjs` writes them; edit packages/, never npm/');
  process.exit(1);
}
console.log(`✓ npm: ${ORDER.length} packages ${values.check ? 'match' : 'written from'} packages/`);
