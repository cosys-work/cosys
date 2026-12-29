/**
 * Compiles a staged package's `src/` to `dist/`: ES modules and their declarations.
 *
 * Node refuses to strip types from a file under `node_modules`, and Deno refuses the same for an npm
 * package, so the npm copies ship JavaScript (founder, 2026-12-27). The sources ship beside it: React
 * Native keeps reading them, because Metro picks `entropy.native.ts` over `entropy.ts` and has no such
 * choice between compiled files that name each other in full.
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import ts from 'typescript';

const SPECIFIER = /((?:from|import)\s*\(?\s*)(['"])(\.{1,2}\/[^'"]+)\2/g;

/** Every file under `dir` that `keep` takes. */
function filesUnder(dir, keep) {
  return readdirSync(dir, { recursive: true })
    .map((name) => join(dir, String(name)))
    .filter((path) => statSync(path).isFile() && keep(path));
}

/** `./deps` as Node wants it: `./deps.js`, or `./schema/index.js` for a folder. */
function named(file, specifier) {
  const base = resolve(dirname(file), specifier);
  if (existsSync(`${base}.js`)) return `${specifier}.js`;
  if (existsSync(join(base, 'index.js'))) return `${specifier}/index.js`;
  if (existsSync(base) && statSync(base).isFile()) return specifier;
  throw new Error(`${file}: cannot resolve ${specifier}`);
}

/**
 * Compiles `target/src` into `target/dist`. `siblings` maps each `@cosys` package already compiled to
 * its folder, and `modules` is the `node_modules` the other dependencies are read from.
 */
export function compile(target, { siblings, modules }) {
  const src = join(target, 'src');
  const dist = join(target, 'dist');
  const roots = filesUnder(src, (path) => /\.ts$/.test(path) && !/\.(native|d)\.ts$/.test(path));
  const paths = { '*': [join(modules, '*')] };
  for (const [name, folder] of siblings) {
    paths[name] = [join(folder, 'dist/index.d.ts')];
    paths[`${name}/*`] = [join(folder, 'dist/*.d.ts')];
  }
  const program = ts.createProgram(roots, {
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts', 'lib.dom.asynciterable.d.ts'],
    types: ['node'],
    typeRoots: [join(modules, '@types')],
    strict: true,
    skipLibCheck: true,
    declaration: true,
    // A package that names its imports in full (`./x.ts`), as Node wants of sources it runs.
    allowImportingTsExtensions: true,
    rewriteRelativeImportExtensions: true,
    rootDir: src,
    outDir: dist,
    paths,
  });
  const result = program.emit();
  const problems = [...ts.getPreEmitDiagnostics(program), ...result.diagnostics];
  if (problems.length > 0) {
    const host = {
      getCurrentDirectory: () => target,
      getCanonicalFileName: (name) => name,
      getNewLine: () => '\n',
    };
    throw new Error(`${target} does not compile\n${ts.formatDiagnostics(problems, host)}`);
  }
  for (const file of filesUnder(dist, (path) => /\.(js|d\.ts)$/.test(path))) {
    const text = readFileSync(file, 'utf8');
    const rewritten = text.replace(
      SPECIFIER,
      (_, head, quote, spec) => head + quote + named(file, spec.replace(/\.ts$/, '')) + quote,
    );
    if (rewritten !== text) writeFileSync(file, rewritten);
  }
}

/** `./src/main.ts` as what it compiles to. */
export const compiledPath = (source) => source.replace('./src/', './dist/').replace(/\.ts$/, '.js');

/** An export map that reads `dist/`, except in React Native, which reads the sources. */
export function compiledExports(exports) {
  return Object.fromEntries(
    Object.entries(exports).map(([path, source]) => {
      const built = source.replace('./src/', './dist/').replace(/\.ts$/, '');
      return [path, { 'react-native': source, types: `${built}.d.ts`, default: `${built}.js` }];
    }),
  );
}
