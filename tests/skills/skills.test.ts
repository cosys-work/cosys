import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';

import { NAMES, namesPage } from '../../scripts/penlog-names.mjs';
import { moduleOf } from './examples.ts';

/**
 * Every package has a skill that says when to use it, and every example in a skill, in a numbered
 * page of a tutorial, and in the READMEs of `func` and `graphoidal` compiles and gives what it says.
 * The packages with a native addon are checked by `scripts/check-skills.mjs`, against real builds.
 */
const root = resolve(import.meta.dirname, '../..');
const out = join(import.meta.dirname, 'generated');
const read = (path: string): string => readFileSync(join(root, path), 'utf8');

const libraries = (JSON.parse(read('npm/publish-order.json')) as string[]).map((folder) => {
  const dir = `packages/${folder}`;
  const { name, exports } = JSON.parse(read(`${dir}/deno.json`)) as {
    name: string;
    exports: string | Record<string, string>;
  };
  const skill = name.slice(1).replace('/', '-');
  const entries = typeof exports === 'string' ? { '.': exports } : exports;
  return { dir, name, entries, skill, path: `${dir}/skills/${skill}/SKILL.md` };
});

/** Every page of a library's tutorial, for the libraries that have one. */
const tutorials = libraries.flatMap(({ dir, skill }) =>
  existsSync(join(root, dir, 'tutorial'))
    ? readdirSync(join(root, dir, 'tutorial'))
        .filter((file) => file.endsWith('.md'))
        .map((file) => ({
          name: `tutorial-${skill}-${file.slice(0, -'.md'.length)}`,
          path: `${dir}/tutorial/${file}`,
        }))
    : [],
);

/** What a skill keeps beside its SKILL.md, to be read when it is needed. */
const references = libraries.flatMap(({ dir, skill }) => {
  const folder = `${dir}/skills/${skill}/references`;
  return existsSync(join(root, folder))
    ? readdirSync(join(root, folder)).map((file) => ({
        name: `${skill}-${file.slice(0, -'.md'.length)}`,
        path: `${folder}/${file}`,
      }))
    : [];
});

const documents = [
  ...libraries.map(({ skill, path }) => ({ name: skill, path })),
  ...tutorials.filter(({ path }) => /\/\d+-[^/]+$/.test(path)),
  ...references.filter(({ path }) => /^```ts$/m.test(read(path))),
  { name: 'readme-func', path: 'packages/func/README.md' },
  { name: 'readme-graphoidal', path: 'packages/graphoidal/README.md' },
  { name: 'readme-prismql', path: 'packages/prismql/README.md' },
  { name: 'readme-penlog', path: 'packages/penlog/README.md' },
  { name: 'readme-inq', path: 'packages/inq/README.md' },
];

beforeAll(() => {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out);
  for (const { name, path } of documents)
    writeFileSync(join(out, `${name}.ts`), moduleOf(read(path)).code);
});

describe.each(libraries)('$name', ({ name, skill, path }) => {
  it('has a skill that says when to use it', () => {
    const text = read(path);
    const head = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(text);
    expect(head, 'front matter with a name and a one-line description').not.toBeNull();
    expect(head?.[1]).toBe(skill);
    expect(head?.[2]).toContain(name);
    expect(head?.[2]?.length).toBeLessThanOrEqual(1024);
    expect(text.split('\n').length).toBeLessThan(500);
    for (const [, link] of text.matchAll(/\]\((?!https?:|attachment:|#)([^)#]+)/g))
      expect(existsSync(resolve(root, dirname(path), link as string)), link).toBe(true);
  });
});

describe('tutorials', () => {
  it.each(tutorials)('$path links to files that exist', ({ path }) => {
    for (const [, link] of read(path).matchAll(/\]\((?!https?:|#)([^)#]+)/g))
      expect(existsSync(resolve(root, dirname(path), link as string)), link).toBe(true);
  });
});

describe('references', () => {
  it.each(references)('$path is named in its SKILL.md', ({ path }) => {
    const [folder = '', file = ''] = path.split('/references/');
    expect(read(`${folder}/SKILL.md`)).toContain(`](references/${file})`);
    // It is read wherever the skill was copied to, so it links to nothing beside it.
    expect(read(path)).not.toMatch(/\]\((?!https:|#)/);
  });
});

describe('the references of PenLog', () => {
  it('have every name, as the source says it', () => {
    // `node scripts/penlog-names.mjs --write` writes the page again.
    expect(readFileSync(NAMES, 'utf8')).toBe(namesPage());
  });

  it("start in Rust as the crate's README does, which the crate's tests run", () => {
    const [start = ''] =
      /^```rust\n[\s\S]*?^```$/m.exec(read('packages/penlog/skills/cosys-penlog/references/rust.md')) ?? [];
    const hidden = /^# .*\n/gm; // what the README hides from a reader of the crate's page
    expect(read('crates/cosys-penlog/README.md').replace(hidden, '')).toContain(start);
  });
});

describe('examples', () => {
  it.each(documents)('$path gives what it says', async ({ name, path }) => {
    expect(moduleOf(read(path)).checks).toBeGreaterThan(0);
    await import(join(out, `${name}.ts`));
  });

  it('compile', () => {
    const files = documents.map(({ name }) => join(out, `${name}.ts`));
    const program = ts.createProgram(files, {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
      strict: true,
      noUncheckedIndexedAccess: true,
      allowImportingTsExtensions: true,
      skipLibCheck: true,
      resolveJsonModule: true,
      noEmit: true,
      types: ['node'],
      paths: Object.fromEntries(
        libraries.flatMap(({ dir, name, entries }) =>
          Object.entries(entries).map(([at, file]) => [
            `${name}${at.slice(1)}`,
            [join(root, dir, file)],
          ]),
        ),
      ),
    });
    const wrong = files.flatMap((f) => {
      const source = program.getSourceFile(f);
      return [
        ...program.getSyntacticDiagnostics(source),
        ...program.getSemanticDiagnostics(source),
      ];
    });
    const said = wrong.map((d) => {
      const line = d.file && d.start !== undefined ? d.file.text.slice(d.start, d.start + 60) : '';
      return `${d.file?.fileName}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')} at ${line}`;
    });
    expect(said).toEqual([]);
  });
});
