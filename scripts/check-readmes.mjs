#!/usr/bin/env node
// `node scripts/check-readmes.mjs [--write]`
//
// The root README and every package's README, in `packages/` and `npm/`, carry the same list of all
// the packages, and it names exactly the packages here. The root README's list is the one to edit:
// `--write` copies it into the others. The publish workflow runs this first, so a release cannot
// carry an old one.
//
// The root README also counts the packages and crates and gives each one's version, all of which
// `--write` fills in from the manifests. The copies leave the versions out: they are published, and
// one package's release would make every other's list old. A crate marked `publish = false` is not
// listed.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = (...path) => readFileSync(join(root, ...path), 'utf8');
const folders = (dir) =>
  readdirSync(join(root, dir), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(dir, entry.name));

const listOf = (text) => /<!-- cosys-packages:start[^\n]*-->[\s\S]*?<!-- cosys-packages:end -->/.exec(text)?.[0];
const problems = [];
const write = process.argv.includes('--write');

/** Every package and crate here, by name, with its version. */
const packages = new Map(folders('packages').map((dir) => JSON.parse(read(dir, 'deno.json'))).map((m) => [m.name, m.version]));
const toolkit = JSON.parse(read('cosyswork', 'package.json'));
const crates = new Map(
  folders('crates')
    .map((dir) => read(dir, 'Cargo.toml'))
    .filter((toml) => !/^publish = false/m.test(toml))
    .map((toml) => [/^name = "([^"]+)"/m.exec(toml)[1], /^version = "([^"]+)"/m.exec(toml)[1]]),
);
const versions = new Map([...packages, [toolkit.name, toolkit.version], ...crates]);

const ROW = /^(\| `([^`]+)`\s*\|)([^|\n]*)\|/gm;
const COUNTS = /<!-- cosys-counts -->[^\n]*\n[^\n]*/;
const original = read('README.md');
const listed = [...original.matchAll(ROW)].map((m) => m[2]).sort();
const here = [...versions.keys()].sort();
for (const name of here) if (!listed.includes(name)) problems.push(`README.md does not list ${name}`);
for (const name of listed) if (!here.includes(name)) problems.push(`README.md lists ${name}, which is not here`);

const unpublished = [...original.matchAll(/^\| `([^`]+)`.*\| not published\s*\|$/gm)].length;
const counts = `<!-- cosys-counts -->\n**${packages.size + 1} packages and ${crates.size} crates.** The packages are ${packages.size} under \`@cosys\` and the \`cosyswork\` toolkit. ${crates.size - unpublished} of the crates are on crates.io.`;
const current = original
  .replace(COUNTS, () => counts)
  .replace(ROW, (row, start, name) => (versions.has(name) ? `${start} ${versions.get(name).padEnd(7)} |` : row));
if (!COUNTS.test(original)) problems.push('README.md has no <!-- cosys-counts --> line');
if (current !== original) {
  if (write) writeFileSync(join(root, 'README.md'), current);
  else problems.push('README.md has an old count or version; run this with --write');
}

/** The list the other READMEs carry: the root's, without its versions. */
const list = (listOf(current) ?? '').replace(/^(\|[^|\n]*\|)[^|\n]*\|/gm, '$1');

let written = 0;
for (const dir of [...folders('packages'), ...folders('npm')]) {
  const text = read(dir, 'README.md');
  const own = listOf(text);
  if (own === list) continue;
  if (write && own !== undefined) {
    writeFileSync(join(root, dir, 'README.md'), text.replace(own, () => list));
    written += 1;
  } else problems.push(`${dir}/README.md has another list, or none; edit the root README's and run this with --write`);
}

/**
 * The README of every crate on crates.io carries the same list, and one of those crates, both from the
 * root's. What stands between a pair of markers is replaced whole.
 */
const crateRows = [...current.matchAll(/^\| `[^`]+`.*\[crates\.io\]\([^)]*\) *\|$/gm)].map(([row]) =>
  row.split('|').slice(1, -1).filter((_, i) => i !== 1).map((cell) => cell.trim()).join(' | '),
);
const crateList = `<!-- cosys-crates:start (edit the root README, then node scripts/check-readmes.mjs --write) -->\n\n| Crate | What it is | crates.io |\n| --- | --- | --- |\n${crateRows.map((row) => `| ${row} |`).join('\n')}\n\n<!-- cosys-crates:end -->`;
const cratesOf = (text) => /<!-- cosys-crates:start[^\n]*-->[\s\S]*?<!-- cosys-crates:end -->/.exec(text)?.[0];
for (const dir of folders('crates')) {
  const text = existsSync(join(root, dir, 'README.md')) ? read(dir, 'README.md') : '';
  if (crateList.includes(`| \`${dir.split('/').pop()}\` |`) && !(listOf(text) && cratesOf(text)))
    problems.push(`${dir} is on crates.io, and its README lacks the list of packages or of crates`);
  let next = text;
  if (listOf(text) !== undefined) next = next.replace(listOf(text), () => list);
  if (cratesOf(text) !== undefined) next = next.replace(cratesOf(text), () => crateList);
  if (next === text) continue;
  if (write) {
    writeFileSync(join(root, dir, 'README.md'), next);
    written += 1;
  } else problems.push(`${dir}/README.md has an old list; run this with --write`);
}

if (problems.length > 0) {
  console.error(`✗ readmes: ${problems.length} problem(s)\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`✓ readmes: ${packages.size + 1} packages and ${crates.size} crates in the root README, the package list alike in every other, ${written} written`);
