#!/usr/bin/env node
// `node scripts/check-readmes.mjs [--write]`
//
// The root README and every package's README, in `packages/` and `npm/`, carry the same list of all
// the packages, and it names exactly the packages here. The root README's list is the one to edit:
// `--write` copies it into the others. The publish workflow runs this first, so a release cannot
// carry an old one.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = (...path) => readFileSync(join(root, ...path), 'utf8');
const folders = (dir) =>
  readdirSync(join(root, dir), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(dir, entry.name));

const listOf = (text) => /<!-- cosys-packages:start[^\n]*-->[\s\S]*?<!-- cosys-packages:end -->/.exec(text)?.[0];
const list = listOf(read('README.md')) ?? '';
const problems = [];

const listed = [...list.matchAll(/^\| `(@cosys\/[^`]+)`/gm)].map((m) => m[1]).sort();
const here = folders('packages').map((dir) => JSON.parse(read(dir, 'deno.json')).name).sort();
for (const name of here) if (!listed.includes(name)) problems.push(`README.md does not list ${name}`);
for (const name of listed) if (!here.includes(name)) problems.push(`README.md lists ${name}, which is not here`);

let written = 0;
for (const dir of [...folders('packages'), ...folders('npm')]) {
  const text = read(dir, 'README.md');
  const own = listOf(text);
  if (own === list) continue;
  if (process.argv.includes('--write') && own !== undefined) {
    writeFileSync(join(root, dir, 'README.md'), text.replace(own, () => list));
    written += 1;
  } else problems.push(`${dir}/README.md has another list, or none; edit the root README's and run this with --write`);
}

if (problems.length > 0) {
  console.error(`✗ readmes: ${problems.length} problem(s)\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`✓ readmes: ${listed.length} packages listed alike in every README, ${written} written`);
