#!/usr/bin/env node
// `node scripts/stage-npm.mjs [--out <dir>]`
//
// Stages the addon-backed packages (parquet, arrow-flight, datafusion) for npm: a copy of each
// package's sources with a generated package.json a registry accepts. Nothing in the repository
// changes; the packages' deno.json files stay the source of truth for name, version and exports,
// and Deno `npm:` import specifiers become ordinary npm dependencies. No native addon binary is
// staged: the loaders look for a built `.node` beside `src/` or in their env var, and return null
// without one, so these versions publish source-only and gain prebuilt binaries in a later one.
// `npm publish --provenance` runs in each staged directory (see .github/workflows/publish.yml).

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const PACKAGES = ['parquet', 'arrow-flight', 'datafusion'];
const HOMEPAGE = 'https://cosys.work';
const REPOSITORY = 'https://github.com/cosys-work/cosys.git';

const { values } = parseArgs({ options: { out: { type: 'string' } } });
const root = resolve(import.meta.dirname, '..');
const out = resolve(values.out ?? join(root, '.stage', 'npm'));

/** Deno `npm:` import specifiers as npm dependencies; subpath mappings (trailing `/`) skipped. */
function dependencies(imports) {
  const deps = {};
  for (const [key, spec] of Object.entries(imports ?? {})) {
    if (key.endsWith('/') || !spec.startsWith('npm:')) continue;
    const m = spec.slice(4).match(/^(@[^/]+\/[^@/]+|[^@/]+)@(.+)$/);
    if (m) deps[m[1]] = m[2];
  }
  return deps;
}

rmSync(out, { recursive: true, force: true });
for (const folder of PACKAGES) {
  const from = join(root, 'packages', folder);
  const deno = JSON.parse(readFileSync(join(from, 'deno.json'), 'utf8'));
  const to = join(out, folder);
  mkdirSync(to, { recursive: true });
  for (const dir of ['src', 'skills']) cpSync(join(from, dir), join(to, dir), { recursive: true });
  for (const extra of ['README.md', 'LICENSE']) {
    if (existsSync(join(from, extra))) cpSync(join(from, extra), join(to, extra));
  }
  const deps = dependencies(deno.imports);
  const manifest = {
    name: deno.name,
    version: deno.version,
    license: deno.license ?? 'Apache-2.0',
    homepage: HOMEPAGE,
    repository: { type: 'git', url: REPOSITORY },
    type: 'module',
    exports: deno.exports,
    files: ['src/', 'skills/', 'README.md', 'LICENSE'],
    publishConfig: { access: 'public' },
    ...(Object.keys(deps).length ? { dependencies: deps } : {}),
  };
  writeFileSync(join(to, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`${deno.name}@${deno.version} -> ${to}`);
}
