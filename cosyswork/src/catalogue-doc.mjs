// `node src/catalogue-doc.mjs` writes catalogue.json's table into the README and the skill.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { GROUPS, isCrate } from './catalogue.mjs';

export const DOCUMENTS = ['README.md', 'skills/cosyswork/SKILL.md'].map((path) =>
  fileURLToPath(new URL(`../${path}`, import.meta.url)),
);

const address = (library) =>
  isCrate(library) ? `https://crates.io/crates/${library.name}` : `https://jsr.io/${library.name}`;

const table = GROUPS.map(({ title, libraries }) =>
  [
    `**${title}**\n`,
    '| Library | What it helps with |',
    '| --- | --- |',
    ...libraries.map((l) => `| [\`${l.name}\`](${address(l)}) | ${l.helps} |`),
  ].join('\n'),
).join('\n\n');

export const withTable = (text) =>
  text.replace(
    /(<!-- catalogue:start -->\n)[\s\S]*?(<!-- catalogue:end -->)/,
    (_, start, end) => `${start}\n${table}\n\n${end}`,
  );

if (process.argv[1] === fileURLToPath(import.meta.url))
  for (const path of DOCUMENTS) writeFileSync(path, withTable(readFileSync(path, 'utf8')));
