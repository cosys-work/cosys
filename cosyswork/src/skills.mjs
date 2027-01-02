import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LIBRARIES, isCrate } from './catalogue.mjs';
import { crateNames, denoVersions } from './project.mjs';

const OWN = fileURLToPath(new URL('../skills', import.meta.url));
const LEDGER = '.cosyswork.json';
const JSR = 'https://jsr.io';

/**
 * Where agents look: `.claude/skills` for Claude Code, `.agents/skills` for those on the shared path,
 * and both when nothing in the project says which is in use.
 */
export function skillFolders(root, { dir, env = process.env } = {}) {
  if (dir) return [join(root, dir)];
  const claude = env.CLAUDECODE || existsSync(join(root, '.claude')) || existsSync(join(root, 'CLAUDE.md'));
  const agents = existsSync(join(root, '.agents'));
  return [
    ...(claude || !agents ? [join(root, '.claude', 'skills')] : []),
    ...(agents || !claude ? [join(root, '.agents', 'skills')] : []),
  ];
}

/** A skill folder's files, by their path inside it. */
function filesIn(folder) {
  return Object.fromEntries(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((path) => [relative(folder, path).replaceAll('\\', '/'), readFileSync(path, 'utf8')]),
  );
}

async function fromJsr({ name, skill }, version, fetcher) {
  const read = async (path) => {
    const response = await fetcher(`${JSR}/${name}/${version}/skills/${skill}/${path}`);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`${response.status} from ${JSR} for ${name}@${version}`);
    return response.text();
  };
  const text = await read('SKILL.md');
  if (text === null) return null;
  // What a skill keeps beside its SKILL.md, by the links in it.
  const beside = [...new Set([...text.matchAll(/\]\((references\/[\w-]+\.md)\)/g)].map((m) => m[1]))];
  const texts = await Promise.all(beside.map(read));
  return {
    'SKILL.md': text,
    ...Object.fromEntries(beside.flatMap((path, n) => (texts[n] === null ? [] : [[path, texts[n]]]))),
  };
}

/**
 * The skills this project should have: the toolkit's own, one for each @cosys package installed, in
 * the version installed, and one for each crate in Cargo.toml. `without` lists packages whose
 * installed version carries no skill.
 */
export async function wantedSkills(root, { fetcher = fetch } = {}) {
  const skills = [{ skill: 'cosyswork', files: filesIn(join(OWN, 'cosyswork')) }];
  const without = [];
  const deno = denoVersions(root);
  const crates = crateNames(root);

  for (const library of LIBRARIES) {
    if (isCrate(library)) {
      if (!crates.has(library.name)) continue;
      if (library.skill) skills.push({ skill: library.skill, files: filesIn(join(OWN, library.skill)) });
      else without.push(`${library.name} (its skill is in ${library.skillIn})`);
      continue;
    }
    const installed = join(root, 'node_modules', library.name);
    let files = null;
    let readme = null;
    if (existsSync(installed)) {
      const folder = join(installed, 'skills', library.skill);
      if (existsSync(folder)) files = filesIn(folder);
      readme = join(installed, 'README.md');
    } else if (deno.has(library.name)) {
      files = await fromJsr(library, deno.get(library.name), fetcher);
      readme = `${JSR}/${library.name}@${deno.get(library.name)}`;
    } else continue;
    if (files) skills.push({ skill: library.skill, files, readme });
    else without.push(library.name);
  }
  return { skills, without };
}

/** A library's skill links to the README two folders up, which is elsewhere once it is copied. */
function placed({ skill, files, readme }, folder) {
  if (!readme) return files;
  const link = readme.startsWith('https:')
    ? readme
    : relative(join(folder, skill), readme).replaceAll('\\', '/');
  return Object.fromEntries(
    Object.entries(files).map(([path, text]) => [path, text.replaceAll('](../../README.md)', `](${link})`)]),
  );
}

const digest = (text) => createHash('sha256').update(text).digest('hex');
const ledgerIn = (folder) =>
  existsSync(join(folder, LEDGER)) ? JSON.parse(readFileSync(join(folder, LEDGER), 'utf8')) : {};

/**
 * Each file of each skill against what is on disk: `current`, `missing`, `stale` (an older copy this
 * tool wrote) or `edited` (a file someone else wrote or changed, which is never overwritten unasked).
 */
export function compare(folder, skills) {
  const ledger = ledgerIn(folder);
  return skills.flatMap((entry) =>
    Object.entries(placed(entry, folder)).map(([path, text]) => {
      const file = `${entry.skill}/${path}`;
      const at = join(folder, file);
      let state = 'missing';
      if (existsSync(at)) {
        const now = readFileSync(at, 'utf8');
        state = now === text ? 'current' : ledger[file] === digest(now) ? 'stale' : 'edited';
      }
      return { file, text, state };
    }),
  );
}

/** Writes what is missing or stale, and what was edited only with `force`. */
export function writeSkills(folder, skills, { force = false } = {}) {
  const ledger = ledgerIn(folder);
  const results = compare(folder, skills);
  for (const { file, text, state } of results) {
    if (state === 'edited' && !force) continue;
    const at = join(folder, file);
    mkdirSync(dirname(at), { recursive: true });
    // A skill folder that links elsewhere, into another project say, is not ours to write through.
    if (relative(realpathSync(folder), realpathSync(dirname(at))).startsWith('..'))
      throw new Error(`${dirname(at)} links outside ${folder}`);
    if (state !== 'current') writeFileSync(at, text);
    ledger[file] = digest(text);
  }
  const sorted = Object.fromEntries(Object.entries(ledger).sort(([a], [b]) => (a < b ? -1 : 1)));
  writeFileSync(join(folder, LEDGER), `${JSON.stringify(sorted, null, 2)}\n`);
  return results;
}
