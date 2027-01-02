import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { DOCUMENTS, withTable } from '../src/catalogue-doc.mjs';
import { LIBRARIES, find, isCrate } from '../src/catalogue.mjs';
import { crateNames, installCommands, managerOf, runnerOf } from '../src/project.mjs';
import { copyStarter } from '../src/starter.mjs';
import { compare, skillFolders, wantedSkills, writeSkills } from '../src/skills.mjs';

const home = fileURLToPath(new URL('..', import.meta.url));
let root;
beforeEach(() => (root = mkdtempSync(join(tmpdir(), 'cosyswork-'))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

const put = (path, text = '') => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const installQr = (text = 'v1 [README](../../README.md)') =>
  put('node_modules/@cosys/qr/skills/cosys-qr/SKILL.md', text);
const cli = (args, env = {}) => {
  const { CLAUDECODE: _, ...clean } = process.env;
  return spawnSync(process.execPath, [join(home, 'bin/cosyswork.mjs'), ...args], {
    cwd: root, encoding: 'utf8', env: { ...clean, ...env },
  });
};

test('every library resolves, and every crate skill it promises is in this package', () => {
  assert.equal(find('peer').name, '@cosys/peer');
  assert.equal(find('piroh').name, 'piroh');
  assert.equal(find('nothing'), undefined);
  for (const library of LIBRARIES) {
    for (const other of library.with ?? []) assert(find(other), other);
    if (isCrate(library) && library.skill)
      assert(existsSync(join(home, 'skills', library.skill, 'SKILL.md')), library.skill);
    if (library.skillIn) assert(find(library.skillIn));
  }
});

test('each bundled skill has the name of its folder and a description', () => {
  for (const folder of readdirSync(join(home, 'skills'))) {
    const text = readFileSync(join(home, 'skills', folder, 'SKILL.md'), 'utf8');
    assert.equal(/^name: (.+)$/m.exec(text)[1], folder);
    assert(/^description: .+ Use when .+$/m.exec(text)[0].length <= 1024 + 13);
  }
});

test('the README and the skill carry the catalogue as it is', () => {
  for (const path of DOCUMENTS) {
    const text = readFileSync(path, 'utf8');
    assert.equal(text, withTable(text), `${path}: run npm run catalogue`);
  }
});

test('the package manager comes from the lockfile', () => {
  put('deno.json', '{}');
  assert.equal(managerOf(root), 'deno');
  put('package.json', '{}');
  assert.equal(managerOf(root), 'npm');
  put('pnpm-lock.yaml');
  assert.equal(managerOf(root), 'pnpm');
  assert.deepEqual(installCommands('deno', ['@cosys/qr']), [['deno', 'add', 'jsr:@cosys/qr']]);
  assert.deepEqual(installCommands('npm', ['@cosys/qr']), [['npm', 'install', '@cosys/qr']]);
});

test('crates are read from every dependency table and nowhere else', () => {
  put('Cargo.toml', '[package]\nname = "prelay"\n[dependencies]\npiroh = "0.1"\nserde.workspace = true\n[dev-dependencies.cosys-plugin-pdf]\nversion = "0.1"\n');
  assert.deepEqual([...crateNames(root)], ['piroh', 'serde', 'cosys-plugin-pdf']);
});

test('skills go where the agent in use looks', () => {
  const [claude, agents] = [join(root, '.claude/skills'), join(root, '.agents/skills')];
  assert.deepEqual(skillFolders(root, { env: {} }), [claude, agents]);
  mkdirSync(join(root, '.agents'));
  assert.deepEqual(skillFolders(root, { env: {} }), [agents]);
  assert.deepEqual(skillFolders(root, { env: { CLAUDECODE: '1' } }), [claude, agents]);
  assert.deepEqual(skillFolders(root, { dir: 'x', env: {} }), [join(root, 'x')]);
});

test('a new app is installed with whatever ran the command', () => {
  const by = (agent) => runnerOf({ npm_config_user_agent: agent });
  assert.equal(by('npm/12.2.2 node/v24.21.0 linux x64 workspaces/false'), 'npm');
  assert.equal(by('pnpm/10.30.3 npm/? node/v24.21.0 linux x64'), 'pnpm');
  assert.equal(by('yarn/4.9.1 npm/? node/v24.21.0 linux x64'), 'yarn');
  assert.equal(by('bun/1.5.0 npm/? node/v24.3.0 linux x64'), 'bun');
  assert.equal(by('something/1.0'), null);
  assert.equal(runnerOf({}), null);
});

test('an installed skill is copied, updated with its package, and kept once edited', async () => {
  installQr();
  const folder = join(root, '.agents/skills');
  const at = join(folder, 'cosys-qr/SKILL.md');
  const sync = async (options) => writeSkills(folder, (await wantedSkills(root)).skills, options);
  const states = async () => compare(folder, (await wantedSkills(root)).skills).find((r) => r.file.startsWith('cosys-qr')).state;

  assert.equal(await states(), 'missing');
  await sync();
  assert.equal(readFileSync(at, 'utf8'), 'v1 [README](../../../node_modules/@cosys/qr/README.md)');
  assert.equal(await states(), 'current');
  assert(existsSync(join(folder, 'cosyswork/example/review.mts')));

  installQr('v2');
  assert.equal(await states(), 'stale');
  await sync();
  assert.equal(readFileSync(at, 'utf8'), 'v2');

  writeFileSync(at, 'mine');
  installQr('v3');
  assert.equal(await states(), 'edited');
  await sync();
  assert.equal(readFileSync(at, 'utf8'), 'mine');
  await sync({ force: true });
  assert.equal(readFileSync(at, 'utf8'), 'v3');
});

test('a skill folder that links out of the project is refused', async () => {
  const outside = mkdtempSync(join(tmpdir(), 'cosyswork-outside-'));
  mkdirSync(join(root, '.agents/skills'), { recursive: true });
  symlinkSync(outside, join(root, '.agents/skills/cosyswork'));
  const { skills } = await wantedSkills(root);
  assert.throws(() => writeSkills(join(root, '.agents/skills'), skills), /links outside/);
  assert.deepEqual(readdirSync(outside), []);
  rmSync(outside, { recursive: true });
});

test('on Deno the skill comes from JSR in the version locked, siblings included', async () => {
  put('deno.lock', JSON.stringify({ jsr: { '@cosys/qr@0.3.0': {}, '@cosys/func@0.4.1': {}, '@std/fs@1.0.0': {} } }));
  const asked = [];
  const fetcher = async (url) => {
    asked.push(url);
    return url.includes('func') ? new Response('', { status: 404 }) : new Response('text');
  };
  const { skills, without } = await wantedSkills(root, { fetcher });
  assert(asked.includes('https://jsr.io/@cosys/qr/0.3.0/skills/cosys-qr/SKILL.md'));
  assert.equal(asked.length, 2);
  assert.deepEqual(skills.map((s) => s.skill), ['cosyswork', 'cosys-qr']);
  assert.deepEqual(without, ['@cosys/func']);
});

test('from JSR a skill brings the files it links to', async () => {
  put('deno.lock', JSON.stringify({ jsr: { '@cosys/qr@0.3.0': {} } }));
  const at = 'https://jsr.io/@cosys/qr/0.3.0/skills/cosys-qr/';
  const held = {
    [`${at}SKILL.md`]: 'See [a](references/a.md), [a again](references/a.md), [b](references/b.md) and [c](../c.md).',
    [`${at}references/a.md`]: 'the first',
  };
  const fetcher = async (url) => new Response(held[url] ?? '', { status: url in held ? 200 : 404 });
  const { skills } = await wantedSkills(root, { fetcher });
  const { files } = skills.find((s) => s.skill === 'cosys-qr');
  assert.deepEqual(Object.keys(files), ['SKILL.md', 'references/a.md']);
});

test('the starter is copied whole into a new folder, and never over one in use', () => {
  const folder = join(root, 'My App');
  copyStarter(folder);
  assert.equal(JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')).name, 'my-app');
  assert.match(readFileSync(join(folder, '.gitignore'), 'utf8'), /\.device/);
  assert(!existsSync(join(folder, 'gitignore')));
  assert(existsSync(join(folder, 'src/cosy/sync.ts')));
  assert.throws(() => copyStarter(folder), /not empty/);
});

test('the starter with screens is copied without build leftovers, and takes a name each platform accepts', () => {
  const folder = join(root, '2 Lists');
  copyStarter(folder, { ui: true });
  const read = (path) => readFileSync(join(folder, path), 'utf8');
  assert.equal(JSON.parse(read('package.json')).name, '2-lists');
  const desktop = JSON.parse(read('apps/desktop/src-tauri/tauri.conf.json'));
  assert.deepEqual([desktop.productName, desktop.identifier], ['2-lists', 'com.example.app2lists']);
  assert.match(read('apps/phone/nativescript.config.ts'), /'com\.example\.app2lists'/);
  assert.match(read('.gitignore'), /node_modules/);
  for (const left of ['node_modules', 'package-lock.json', 'apps/desktop/src-tauri/target', 'apps/desktop/dist'])
    assert(!existsSync(join(folder, left)), left);
});

test('only --rx brings ReactiveScript, and then both apps show those screens', () => {
  for (const rx of [false, true]) {
    const folder = join(root, `rx-${rx}`);
    copyStarter(folder, { ui: true, rx });
    const read = (path) => readFileSync(join(folder, path), 'utf8');
    assert.equal(existsSync(join(folder, 'packages/ui/src/screens-rx/app.rx')), rx);
    assert(existsSync(join(folder, 'packages/ui/src/screens/app.tsx')));
    for (const app of ['desktop', 'phone']) assert.equal(read(`apps/${app}/src/main.tsx`).includes('@app/ui/screens-rx'), rx);
    for (const file of ['package.json', 'packages/ui/package.json', 'test/candidates.ts', 'test/boundaries.test.ts', 'vitest.config.mts'])
      assert.equal(/reactivescript|screens-rx/i.test(read(file)), rx, file);
  }
});

test('the command line lists, plans, copies and checks', () => {
  assert.match(cli(['list']).stdout, /@cosys\/peer/);
  assert.match(cli(['add', 'peer']).stderr, /no package.json/);
  assert.match(cli(['add', 'nope']).stderr, /no library called nope/);
  assert.match(cli(['--nope']).stderr, /Unknown option/);
  assert.match(cli(['new']).stderr, /name one folder/);
  assert.match(cli(['new', 'x', '--with', 'deno']).stderr, /runs on Node/);
  cli(['new', 'x', '--dry-run']);
  assert.match(cli(['new', 'x', '--ui', '--dry-run']).stdout, /starter with screens/);
  assert.match(cli(['new', 'x', '--ui', '--rx', '--dry-run']).stdout, /in ReactiveScript/);
  assert.match(cli(['new', 'x', '--rx']).stderr, /needs --ui/);
  assert(!existsSync(join(root, 'x')));
  put('package.json', '{}');
  const plan = cli(['add', 'peer', 'qr', 'prelay', '--dry-run']);
  assert.match(plan.stdout, /\$ npm install @cosys\/peer @cosys\/crypto @cosys\/record @cosys\/qr\n/);
  assert.match(plan.stdout, /cargo install prelay --locked/);
  assert.match(cli(['add', 'piroh']).stderr, /needs a Cargo.toml/);
  assert(!existsSync(join(root, '.agents')));

  installQr();
  assert.equal(cli(['check']).status, 1);
  assert.equal(cli(['skills'], { CLAUDECODE: '1' }).status, 0);
  assert.equal(cli(['check'], { CLAUDECODE: '1' }).status, 0);
});
