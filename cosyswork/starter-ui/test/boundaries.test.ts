/** What each part may import. This is what keeps one core running on a computer and on a phone. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'vitest';

const root = join(import.meta.dirname, '..');
const solid = ['solid-js'];
const RULES: Record<string, readonly string[]> = {
  'packages/contract/src': [],
  'packages/bisim/src': [],
  'packages/sync/src': ['@app/contract', '@cosys/', 'zod'],
  'packages/model/src': ['@app/contract', '@app/sync', 'zod', ...solid],
  'packages/ui/src/screens': ['@app/model', ...solid],
  'packages/ui/src/screens-rx': ['@app/model', '@reactivescript/runtime', ...solid],
  'packages/ui/src/dom': ['@solidjs/web', ...solid],
  'packages/ui/src/phone': ['@nativescript-community/solid-js', ...solid],
  'packages/host-memory/src': ['@app/contract'],
  'packages/host-tauri/src': ['@app/contract', '@tauri-apps/'],
  'packages/host-nativescript/src': ['@app/contract', '@nativescript/', '@nativescript-community/sqlite', '@valor/nativescript-websockets'],
};

const importsOf = (text: string): string[] =>
  [...text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"]([^'"]+)['"]/g)].map((found) => found[1]!);
const allowed = (name: string, rule: readonly string[]) =>
  name.startsWith('.') || rule.some((one) => (one.endsWith('/') ? name.startsWith(one) : name === one || name.startsWith(`${one}/`)));

test.each(Object.entries(RULES))('%s imports only what it may', (folder, rule) => {
  const files = readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' }).filter((file) => /\.(tsx?|rx)$/.test(file));
  expect(files).not.toEqual([]);
  const wrong = files.flatMap((file) =>
    importsOf(readFileSync(join(root, folder, file), 'utf8')).filter((name) => !allowed(name, rule)).map((name) => `${file}: ${name}`),
  );
  expect(wrong).toEqual([]);
});

test('every package has a rule', () => {
  const packages = readdirSync(join(root, 'packages')).filter((name) => !name.startsWith('.'));
  expect(packages.filter((name) => !Object.keys(RULES).some((folder) => folder.startsWith(`packages/${name}/`)))).toEqual([]);
});
