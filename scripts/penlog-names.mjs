// `node scripts/penlog-names.mjs --write`
//
// Writes `references/names.md` of PenLog's skill: every name that `@cosys/penlog` exports, with the first sentence of its
// comment in the source. Without `--write` it says whether the file is up to date. `tests/skills` holds it to that too.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

const root = resolve(import.meta.dirname, '..');
const dir = join(root, 'packages/penlog');
export const NAMES = join(dir, 'skills/cosys-penlog/references/names.md');

/** Files under `src`, by what an app wants of them. A file that is in none of them fails. */
const GROUPS = [
  ['Open and keep a log', 'kernel/open kernel/log kernel/sealed kernel/engine kernel/disk kernel/vault kernel/signed node'],
  ['Say what a record holds', 'kernel/kinds kernel/words kernel/archetypes user/receipts'],
  ['Write and read one thing', 'user/records user/diff-records user/edit user/modes kernel/wholes kernel/diff'],
  ['Share and back up', 'kernel/remote kernel/mailbox kernel/ring kernel/backup kernel/interest kernel/order kernel/large-sets'],
  ['Who may write, and which records count', 'kernel/members kernel/stolen kernel/seals'],
  ['Time series and stretches', 'user/series user/follow'],
  ['Vectors and searches by meaning', 'user/vectors user/embeddings user/postgres kernel/notes'],
  ['Arrays', 'user/arrays user/sparse user/blocks user/zoom user/frames'],
  ['Links', 'user/graph user/typedb user/paths'],
  ['Files', 'user/files'],
  ['SQL, tables and reports', 'user/sql user/shape user/views user/versioned user/reads user/frontier user/parquet user/why user/provenance drizzle prisma'],
  ['Tools for an agent', 'user/tools'],
  ['To write a reader, an engine or a store of your own', 'user/answer user/table user/json kernel/tile kernel/filter user/plan testing'],
];

/** For the names whose comment is above a group of them, or that have none. */
const SAID = {
  ANSWERS: 'The role that points from a receipt to the request it answers.',
  ERASED: 'The role that points from a receipt to a record that was erased.',
  ERASURE_RECEIPT: 'The concept of a receipt for a request to erase.',
  REMAINS: 'The role that points from a receipt to a record that still says something of an erased one.',
  isBlock: 'Whether a value in a body names a block kept by `putBlock`.',
  fields: 'The fields of a message of a Substrait plan.',
  text: 'A field of a plan read as text.',
  no: 'Ends the judging of a plan with a reason.',
  NotFree: 'Why a plan is not free of coordination.',
};

export function namesPage() {
  const { exports: entries } = JSON.parse(readFileSync(join(dir, 'deno.json'), 'utf8'));
  const files = Object.entries(entries).map(([at, file]) => [at.slice(1), join(dir, file)]);
  const program = ts.createProgram(files.map(([, file]) => file), {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    skipLibCheck: true,
    noEmit: true,
    types: [],
  });
  const checker = program.getTypeChecker();
  const found = files.flatMap(([at, file]) =>
    checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(file))).map((named) => {
      const symbol = named.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(named) : named;
      const source = symbol.declarations[0].getSourceFile().fileName;
      const comment = ts.displayPartsToString(symbol.getDocumentationComment(checker)).replace(/\s+/g, ' ');
      const first = comment.split(/(?<=\.)\s/)[0].replaceAll('|', '\\|');
      return {
        name: named.name,
        from: at,
        value: Boolean(symbol.flags & ts.SymbolFlags.Value),
        file: source.slice(source.indexOf('/packages/penlog/src/') + 21, -'.ts'.length),
        says: first || SAID[named.name] || '',
      };
    }),
  );

  const lines = [
    '# Every name in @cosys/penlog',
    '',
    '<!-- Written by `node scripts/penlog-names.mjs --write` from the comments in the source. -->',
    '',
    'Look a name up here before you write a helper of your own. The names come from `@cosys/penlog`, unless the line says another entry,',
    'such as `/node`. The types of their options and answers stand under each table.',
  ];
  const left = new Set(found);
  for (const [title, sources] of GROUPS) {
    const own = sources.split(' ').flatMap((file) => found.filter((n) => n.file === file));
    for (const n of own) left.delete(n);
    lines.push('', `## ${title}`, '', '| Name | What it is |', '| --- | --- |');
    for (const { name, from, says } of own.filter((n) => n.value)) {
      if (!says) throw new Error(`${name} has no comment that says what it is`);
      lines.push(`| \`${name}\`${from && ` (\`${from}\`)`} | ${says} |`);
    }
    const types = own.filter((n) => !n.value).map((n) => `\`${n.name}\``);
    if (types.length) lines.push('', `Types: ${types.join(', ')}.`);
  }
  if (left.size) throw new Error(`in no group: ${[...left].map((n) => `${n.name} (${n.file})`).join(', ')}`);
  return `${lines.join('\n')}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const page = namesPage();
  if (process.argv.includes('--write')) writeFileSync(NAMES, page);
  else if (readFileSync(NAMES, 'utf8') !== page) {
    console.error('names.md is not what the source says: run node scripts/penlog-names.mjs --write');
    process.exitCode = 1;
  }
}
