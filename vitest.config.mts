// `npx vitest run`: the package suites, in Node, over the sources in `packages/`.
//
// Each package is one project. `@cosys/<name>` resolves through the exports in that package's
// `deno.json`, so a suite tests its siblings as they are here and not a released copy.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

// Local time in these tests is Nepal time.
process.env.TZ = 'Asia/Kathmandu';

const packages = join(import.meta.dirname, 'packages');

/** Suites written for `node:test`, which `deno test` runs. */
const DENO = [
  'bridge/tests/loop-delivery-and-file-state.test.ts',
  'bridge/tests/tick-erasure-durability.test.ts',
  'log/tests/logger-sink-failure-recovery.test.ts',
  'peer/tests/honour-erasure-post-request-rows.test.ts',
];

const alias = readdirSync(packages).flatMap((folder) => {
  const { name, exports } = JSON.parse(readFileSync(join(packages, folder, 'deno.json'), 'utf8'));
  const entries = typeof exports === 'string' ? { '.': exports } : exports;
  return [
    ...Object.entries(entries as Record<string, string>).map(([at, file]) => ({
      find: new RegExp(`^${name}${at.slice(1)}$`),
      replacement: join(packages, folder, file),
    })),
    // The npm copies open `src/` too, for what an entry point does not name.
    { find: new RegExp(`^${name}/src/(.+)$`), replacement: join(packages, folder, 'src/$1.ts') },
  ];
});

/** `peer` is tested over the entropy source React Native uses, with a stand-in for `expo-crypto`. */
const native = [
  { find: /^\.\/entropy\.ts$/, replacement: join(packages, 'crypto/src/entropy.native.ts') },
  { find: 'expo-crypto', replacement: join(packages, 'crypto/tests/expo-crypto.ts') },
];

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: 'skills',
          root: import.meta.dirname,
          environment: 'node',
          include: ['tests/skills/*.test.ts'],
          testTimeout: 120_000,
        },
      },
      {
        test: {
          name: 'scripts',
          root: import.meta.dirname,
          environment: 'node',
          include: ['tests/scripts/*.test.ts'],
        },
      },
      ...readdirSync(packages)
        .filter((folder) => existsSync(join(packages, folder, 'tests')))
        .map((folder) => ({
          resolve: { alias: folder === 'peer' ? [...native, ...alias] : alias },
          test: {
            name: folder,
            root: join(packages, folder),
            environment: 'node',
            include: ['tests/**/*.test.ts'],
            exclude: DENO.filter((path) => path.startsWith(`${folder}/`)).map((path) => path.slice(folder.length + 1)),
            testTimeout: 30_000,
            // Peer names no kind of record; its suites load a small modality that registers some.
            setupFiles: folder === 'peer' ? ['tests/modality.ts'] : [],
          },
        })),
    ],
  },
});
