#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { GROUPS, find, isCrate } from '../src/catalogue.mjs';
import { installCommands, managerOf, runnerOf } from '../src/project.mjs';
import { hasPlugin, NX_VERSION, nxJson, stepsOf } from '../src/nx.mjs';
import { copyStarter } from '../src/starter.mjs';
import { compare, skillFolders, wantedSkills, writeSkills } from '../src/skills.mjs';

const HELP = `cosyswork: build peer-to-peer, local-first apps with the @cosys libraries and your agent

  cosyswork new <folder>          start an app: two devices that pair, sync and leave each other mail
  cosyswork new <folder> --ui     the same with screens: a Tauri and a NativeScript app over one core
  cosyswork list [--json]         the libraries, and what each helps with
  cosyswork add <library...>      install libraries and give your agent their skills
  cosyswork skills [--force]      copy the skills of every installed library again
  cosyswork check                 fail if a skill is missing, out of date or edited
  cosyswork cache [script]        run a check script's steps side by side with Nx, and skip what has not changed

  --rx                             with --ui: the screens in ReactiveScript, which is experimental
  --with <npm|pnpm|yarn|bun|deno>  the package manager, when the lockfile, or how you ran this, does not say
  --dir <folder>                   where skills go, when it is not .claude/skills or .agents/skills
  --dry-run                        with new, add and cache: print the commands and run nothing
`;

const fail = (message) => {
  console.error(`cosyswork: ${message}`);
  process.exit(1);
};

const options = {
  json: { type: 'boolean' },
  ui: { type: 'boolean' },
  rx: { type: 'boolean' },
  force: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  with: { type: 'string' },
  dir: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
};
let parsed;
try {
  parsed = parseArgs({ options, allowPositionals: true });
} catch (error) {
  fail(error.message);
}
const { values, positionals } = parsed;
const [command, ...names] = positionals;
const root = process.cwd();

function list() {
  if (values.json) return console.log(JSON.stringify(GROUPS, null, 2));
  for (const { title, libraries } of GROUPS) {
    console.log(`\n${title}`);
    for (const { name, helps } of libraries) console.log(`  ${name.padEnd(23)}${helps}`);
  }
  console.log('\nAdd one with: npx cosyswork add peer');
}

async function skills(root = process.cwd()) {
  const { skills: wanted, without } = await wantedSkills(root);
  for (const folder of skillFolders(root, values)) {
    const results = writeSkills(folder, wanted, values);
    const wrote = results.filter((r) => r.state !== 'current' && (r.state !== 'edited' || values.force));
    const at = relative(root, folder) || '.';
    console.log(`${wanted.length} skills in ${at}, ${wrote.length} files written`);
    for (const { file } of results.filter((r) => r.state === 'edited' && !values.force))
      console.log(`  kept your edits in ${file} (--force replaces them)`);
  }
  for (const name of without) console.log(`  no skill in the installed ${name}`);
}

async function check() {
  const { skills: wanted } = await wantedSkills(root);
  const wrong = skillFolders(root, values).flatMap((folder) =>
    compare(folder, wanted)
      .filter((r) => r.state !== 'current')
      .map((r) => `${r.state.padEnd(8)}${relative(root, join(folder, r.file))}`),
  );
  if (wrong.length === 0) return console.log(`${wanted.length} skills are up to date`);
  console.error(wrong.join('\n'));
  fail('run "npx cosyswork skills"');
}

async function create() {
  if (names.length !== 1) fail('name one folder, for example: cosyswork new my-app');
  if (values.rx && !values.ui) fail('--rx chooses the language of the screens, so it needs --ui');
  const manager = values.with ?? runnerOf() ?? 'npm';
  if (!['npm', 'pnpm', 'yarn', 'bun'].includes(manager)) fail('the starter runs on Node: use --with npm, pnpm, yarn or bun');
  const folder = resolve(root, names[0]);
  if (values['dry-run']) return console.log(`copy the ${values.ui ? `starter with screens${values.rx ? ' in ReactiveScript' : ''}` : 'starter'} to ${folder}\n$ ${manager} install`);
  copyStarter(folder, values);
  // Without a node_modules folder the libraries' skills could not be found. Yarn 1 ignores this file.
  if (manager === 'yarn') writeFileSync(join(folder, '.yarnrc.yml'), 'nodeLinker: node-modules\n');
  console.log(`$ ${manager} install`);
  const { status, error } = spawnSync(manager, ['install'], { stdio: 'inherit', cwd: folder });
  if (status !== 0) fail(error ? `${manager}: ${error.message}` : `${manager} exited with ${status}`);
  await skills(folder);
  console.log(`\nYour app is in ${names[0]}. Read its README, then run "${manager} run test" there.`);
}

async function add() {
  if (names.length === 0) fail('name a library, for example: cosyswork add peer');
  const libraries = names.map((name) => find(name) ?? fail(`no library called ${name}; see cosyswork list`));
  const packages = [
    ...new Set(libraries.filter((l) => !isCrate(l)).flatMap((l) => [l.name, ...(l.with ?? [])])),
  ];
  const crates = libraries.filter((l) => isCrate(l) && !l.binary).map((l) => l.name);
  const manager = values.with ?? managerOf(root);
  if (!['npm', 'pnpm', 'yarn', 'bun', 'deno'].includes(manager)) fail(`--with ${manager} is not known`);
  if (packages.length > 0 && manager !== 'deno' && !existsSync(join(root, 'package.json')))
    fail('no package.json or deno.json here; make one first with "npm init" or "deno init"');
  if (crates.length > 0 && !existsSync(join(root, 'Cargo.toml')))
    fail(`${crates.join(', ')} needs a Cargo.toml here`);

  const commands = [
    ...installCommands(manager, packages),
    ...(crates.length > 0 ? [['cargo', 'add', ...crates]] : []),
  ];
  for (const [program, ...args] of commands) {
    console.log(`$ ${[program, ...args].join(' ')}`);
    if (values['dry-run']) continue;
    const { status, error } = spawnSync(program, args, { stdio: 'inherit', cwd: root });
    if (status !== 0) fail(error ? `${program}: ${error.message}` : `${program} exited with ${status}`);
  }

  if (!values['dry-run']) await skills();
  for (const library of libraries) {
    if (library.binary) console.log(`${library.name} is a server: cargo install ${library.name} --locked`);
    if (library.addon)
      console.log(`${library.name} needs its native addon, the ${library.addon} crate, built once: see its skill`);
  }
}

function cache() {
  const at = (name) => join(root, name);
  if (!existsSync(at('package.json'))) fail('no package.json here');
  const { scripts = {} } = JSON.parse(readFileSync(at('package.json'), 'utf8'));
  const chain = names[0] ?? ['check', 'test'].find((name) => Object.hasOwn(scripts, name));
  if (chain === undefined || !Object.hasOwn(scripts, chain))
    fail(`name the script that runs your checks, one of: ${Object.keys(scripts).join(', ') || 'package.json has none'}`);
  const existing = existsSync(at('nx.json')) ? JSON.parse(readFileSync(at('nx.json'), 'utf8')) : null;
  if (existing !== null && hasPlugin(existing)) return console.log('nx.json has cosyswork/nx already; its options are there to edit');

  const manager = values.with ?? managerOf(root);
  const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  const dev = { npm: ['install', '--save-dev', '--save-exact'], pnpm: ['add', '-D', '-E'], yarn: ['add', '-D', '-E'], bun: ['add', '-d', '-E'] }[manager];
  if (dev === undefined) fail('Nx needs npm, pnpm, yarn or bun');
  // pnpm and Yarn refuse to add to the root of a workspace unless they are told it is meant.
  const workspace = existsSync(at('pnpm-workspace.yaml')) && manager === 'pnpm' ? ['-w'] : [];
  const install = [...dev, ...workspace, `nx@${NX_VERSION}`, `cosyswork@${version}`];
  console.log(`$ ${manager} ${install.join(' ')}`);
  if (!values['dry-run']) {
    const { status, error } = spawnSync(manager, install, { stdio: 'inherit', cwd: root });
    if (status !== 0) fail(error ? `${manager}: ${error.message}` : `${manager} exited with ${status}`);
  }
  const json = nxJson(scripts, chain, existing);
  if (values['dry-run']) return console.log(`write nx.json:\n${JSON.stringify(json, null, 2)}`);
  writeFileSync(at('nx.json'), `${JSON.stringify(json, null, 2)}\n`);
  const ignored = existsSync(at('.gitignore')) ? readFileSync(at('.gitignore'), 'utf8') : '';
  if (!/^\/?\.nx\/?$/m.test(ignored)) writeFileSync(at('.gitignore'), `${ignored}${ignored === '' || ignored.endsWith('\n') ? '' : '\n'}.nx/\n`);
  const steps = stepsOf(scripts[chain], scripts, [chain]);
  console.log(`\nwrote nx.json. Run your checks with: npx nx ${chain}`);
  console.log(steps.length > 0 ? `${steps.length} steps run side by side, and one that passed on the same files is skipped.` : `"${chain}" is one step; split it into scripts joined by && to run them side by side.`);
  console.log('The cache stays on this machine. A step that needs the network or the time belongs under "uncached" in nx.json.');
}

if (values.version) {
  console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
} else if (values.help || !command) {
  console.log(HELP);
} else {
  const run = { new: create, list, add, skills: () => skills(), check, cache }[command] ?? fail(`no command called ${command}\n\n${HELP}`);
  try {
    await run();
  } catch (error) {
    fail(error.message);
  }
}
