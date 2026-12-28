#!/usr/bin/env node
// `node scripts/stage-npm.mjs [--out <dir>] [--addons <dir>]`
//
// Stages the addon-backed packages (`platforms.mjs`) for npm. Nothing in the
// repository changes; the packages' deno.json files stay the source of truth for name, version and
// exports, and Deno `npm:` import specifiers become ordinary npm dependencies.
//
//   <out>/packages/<name>    the sources, and `dist/` compiled from them, which every export names
//   <out>/platforms/<name>   one package a platform, holding only its addon (`platforms.mjs`)
//
// `--addons` is a folder with `<os>-<cpu>/<addon>.node` for every platform, as `addons.yml` builds
// them. A package whose addon is in none of them is left out; one that lacks a platform is an error.
// Without it no platform package is staged, and the main packages do not name any, which is for
// a local look: the publish workflow always passes it. TypeScript and `@types/node` are read from
// `node_modules`, with the packages' own dependencies.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';

import ts from 'typescript';

import { ADDONS, PLATFORMS } from './platforms.mjs';

const HOMEPAGE = 'https://cosys.work';
const REPOSITORY = 'https://github.com/cosys-work/cosys.git';

/** What npm shows under each package's name, by its folder in `packages/`. */
const DESCRIPTIONS = {
  parquet: 'Reads local Parquet files as read-only SQL tables in Quereus, fetching only the columns and rows a query asks for.',
  'arrow-flight': 'Serves a folder of Parquet files to other programs on the same machine as an Arrow Flight SQL server, behind a token.',
  datafusion: 'Runs SQL and Substrait queries over tables you pass in from TypeScript, with Apache DataFusion. Queries only.',
  piroh: 'Direct, encrypted connections between two devices for @cosys/peer in Node.js, Bun and Deno, through one relay you name.',
};

const { values } = parseArgs({ options: { out: { type: 'string' }, addons: { type: 'string' } } });
const root = resolve(import.meta.dirname, '..');
const out = resolve(values.out ?? join(root, '.stage'));
const addons = values.addons && resolve(values.addons);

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

/** Compiles `to/src` into `to/dist`: Node strips no types under `node_modules`. */
function compile(to) {
  const src = join(to, 'src');
  const dist = join(to, 'dist');
  const program = ts.createProgram(
    readdirSync(src).map((name) => join(src, name)),
    {
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      lib: ['lib.es2023.d.ts', 'lib.dom.d.ts'],
      types: ['node'],
      typeRoots: [join(root, 'node_modules/@types')],
      paths: { '*': [join(root, 'node_modules/*')] },
      strict: true,
      skipLibCheck: true,
      declaration: true,
      allowImportingTsExtensions: true,
      rewriteRelativeImportExtensions: true,
      rootDir: src,
      outDir: dist,
    },
  );
  const { diagnostics } = program.emit();
  const problems = [...ts.getPreEmitDiagnostics(program), ...diagnostics];
  if (problems.length > 0) {
    const host = { getCurrentDirectory: () => to, getCanonicalFileName: (f) => f, getNewLine: () => '\n' };
    console.error(ts.formatDiagnostics(problems, host));
    process.exit(1);
  }
  for (const name of readdirSync(dist).filter((file) => file.endsWith('.d.ts'))) {
    const text = readFileSync(join(dist, name), 'utf8');
    writeFileSync(join(dist, name), text.replace(/((?:from|import)\s*\(?\s*['"]\.[^'"]+)\.ts(['"])/g, '$1.js$2'));
  }
}

const write = (to, manifest) => writeFileSync(join(to, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);

rmSync(join(out, 'packages'), { recursive: true, force: true });
rmSync(join(out, 'platforms'), { recursive: true, force: true });
for (const [folder, addon] of Object.entries(ADDONS)) {
  const builtFor = ({ os, cpu }) => join(addons, `${os}-${cpu}`, `${addon}.node`);
  if (addons && !PLATFORMS.some((platform) => existsSync(builtFor(platform)))) continue;
  if (!DESCRIPTIONS[folder]) throw new Error(`stage-npm: no description for ${folder}`);
  const from = join(root, 'packages', folder);
  const deno = JSON.parse(readFileSync(join(from, 'deno.json'), 'utf8'));
  const shared = {
    version: deno.version,
    license: deno.license ?? 'Apache-2.0',
    homepage: HOMEPAGE,
    repository: { type: 'git', url: `git+${REPOSITORY}`, directory: `packages/${folder}` },
    publishConfig: { access: 'public' },
  };

  const platforms = {};
  for (const { os, cpu, libc } of addons ? PLATFORMS : []) {
    const built = builtFor({ os, cpu });
    if (!existsSync(built)) {
      console.error(`stage-npm: no ${built}`);
      process.exit(1);
    }
    const name = `${deno.name}-${os}-${cpu}`;
    const to = join(out, 'platforms', `${folder}-${os}-${cpu}`);
    mkdirSync(to, { recursive: true });
    cpSync(built, join(to, `${addon}.node`));
    cpSync(join(from, 'LICENSE'), join(to, 'LICENSE'));
    writeFileSync(join(to, 'README.md'), `# ${name}\n\nThe native addon of [\`${deno.name}\`](https://www.npmjs.com/package/${deno.name}) for ${os} on ${cpu}. That package installs it.\n`);
    write(to, {
      name,
      description: `The native addon of ${deno.name} for ${os} on ${cpu}.`,
      ...shared,
      main: `${addon}.node`,
      files: [`${addon}.node`, 'README.md', 'LICENSE'],
      os: [os],
      cpu: [cpu],
      ...(libc ? { libc: [libc] } : {}),
    });
    platforms[name] = deno.version;
  }

  const to = join(out, 'packages', folder);
  mkdirSync(to, { recursive: true });
  for (const dir of ['src', 'skills']) cpSync(join(from, dir), join(to, dir), { recursive: true });
  for (const extra of ['README.md', 'LICENSE']) cpSync(join(from, extra), join(to, extra));
  compile(to);
  const deps = dependencies(deno.imports);
  const exports = Object.fromEntries(
    Object.entries(deno.exports).map(([path, source]) => {
      const built = source.replace('./src/', './dist/').replace(/\.ts$/, '');
      return [path, { types: `${built}.d.ts`, default: `${built}.js` }];
    }),
  );
  write(to, {
    name: deno.name,
    description: DESCRIPTIONS[folder],
    ...shared,
    type: 'module',
    main: exports['.'].default,
    types: exports['.'].types,
    exports,
    files: ['dist/', 'src/', 'skills/', 'README.md', 'LICENSE'],
    ...(Object.keys(deps).length ? { dependencies: deps } : {}),
    ...(Object.keys(platforms).length ? { optionalDependencies: platforms } : {}),
  });
  console.log(`${deno.name}@${deno.version}, ${Object.keys(platforms).length} platforms`);
}
