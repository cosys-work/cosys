// `deno run -A scripts/check-skills.mjs`
//
// Runs the examples in the skills of the three Arrow packages against real builds of their addons,
// named by VT_PARQUET_ADDON, VT_DATAFUSION_ADDON and VT_FLIGHT_ADDON. The `ts` blocks of a skill are
// one program, top to bottom. A statement followed by `// => value`, on its line or the next, must
// give that value, and a line that ends in `// throws` must throw. Each skill runs in a process of
// its own, in a folder holding `cold.parquet` and `snapshots/cold.parquet`.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';

const root = resolve(import.meta.dirname, '..');
const SKILLS = [
  ['parquet', 'VT_PARQUET_ADDON'],
  ['datafusion', 'VT_DATAFUSION_ADDON'],
  ['arrow-flight', 'VT_FLIGHT_ADDON'],
];

/** The skill's program, and how many of its statements are checked. */
export function programOf(text) {
  // Git writes CRLF on Windows.
  const markdown = text.replaceAll('\r\n', '\n');
  const code = [...markdown.matchAll(/^```ts\n([\s\S]*?)^```$/gm)].map((m) => m[1]).join('\n');
  let checks = 0;
  const lines = code.split('\n').map((line, i, all) => {
    const thrown = /^(.*;)\s*\/\/ throws$/.exec(line);
    if (thrown) {
      checks += 1;
      return `await assert.rejects(async () => { ${thrown[1]} });`;
    }
    const own = /^(\S.*);\s*\/\/ => (.*)$/.exec(line);
    const next = /^\/\/ => (.*)$/.exec(all[i + 1] ?? '');
    const said = own?.[2] ?? next?.[1];
    if (said === undefined) return line;
    checks += 1;
    return `assert.deepEqual(${own?.[1] ?? line.replace(/;\s*$/, '')}, ${said});`;
  });
  return { checks, code: `import assert from 'node:assert/strict';\n${lines.join('\n')}\nprocess.exit(0);\n` };
}

let failed = 0;
for (const [name, variable] of SKILLS) {
  const addon = process.env[variable];
  if (!addon) {
    console.error(`✗ ${name}: set ${variable} to a build of the addon`);
    failed += 1;
    continue;
  }
  const { code, checks } = programOf(
    readFileSync(join(root, 'packages', name, 'skills', `cosys-${name}`, 'SKILL.md'), 'utf8'),
  );
  const dir = mkdtempSync(join(tmpdir(), 'cosys-skill-'));
  // Beside the package, so `@cosys/<name>` resolves through the workspace.
  const file = join(root, 'packages', name, `.skill-${process.pid}.ts`);
  try {
    mkdirSync(join(dir, 'snapshots'));
    for (const at of ['cold.parquet', 'snapshots/cold.parquet'])
      copyFileSync(join(root, 'scripts/fixtures/cold.parquet'), join(dir, at));
    writeFileSync(file, code.includes("from 'node:process'") ? code : `import process from 'node:process';\n${code}`);
    const run = spawnSync(process.execPath, ['run', '-A', '--no-lock', '--check', file], {
      cwd: dir,
      env: { ...process.env, [variable]: resolve(addon) },
      encoding: 'utf8',
      timeout: 60_000,
    });
    if (run.status === 0 && checks > 0) console.log(`✓ ${name}: ${checks} examples`);
    else {
      failed += 1;
      console.error(`✗ ${name}, ${checks} examples, exit ${run.status ?? run.signal}\n${run.stdout}${run.stderr}`);
    }
  } finally {
    rmSync(file, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}
process.exit(failed === 0 ? 0 : 1);
