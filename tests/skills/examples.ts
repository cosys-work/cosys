/**
 * Turns the `ts` blocks of a Markdown file into one module that runs and checks itself. Blocks share
 * a scope, in order, as a reader follows them. A statement followed by `// => value` must give that
 * value (an object may have more members than the comment shows), and one followed by
 * `// throws Name` must throw that error.
 */
import ts from 'typescript';
import { expect } from 'vitest';

export const blocksOf = (markdown: string): string[] =>
  [...markdown.matchAll(/^```ts\n([\s\S]*?)^```$/gm)].map((m) => m[1] as string);

/** The `//` comments after a statement, on its line or directly under it, as one text. */
function noteOf(text: string, end: number): string | null {
  const [first = '', ...rest] = text.slice(end).split('\n');
  const lines: string[] = [];
  const at = /^\s*\/\/ ?(.*)$/;
  if (at.test(first)) lines.push((at.exec(first) as RegExpExecArray)[1] as string);
  else if (first.trim() !== '') return null;
  for (const line of rest) {
    const m = /^\s*\/\/ ?(.*)$/.exec(line);
    if (!m) break;
    lines.push(m[1] as string);
  }
  return lines.join('\n').trim();
}

/** The value a note starts with: the longest prefix, by whole lines, that is an expression. */
function valueIn(note: string): string {
  const lines = note.slice(2).trim().split('\n');
  for (let n = lines.length; n > 0; n -= 1) {
    const value = lines.slice(0, n).join('\n');
    const probe = ts.transpileModule(`(${value}\n);`, { reportDiagnostics: true });
    if (probe.diagnostics?.length === 0) return value;
  }
  throw new Error(`no value in: ${note}`);
}

/** The module, and how many of its statements are checked. */
export function moduleOf(markdown: string): { readonly code: string; readonly checks: number } {
  const text = blocksOf(markdown).join('\n');
  const file = ts.createSourceFile('example.ts', text, ts.ScriptTarget.ES2022, true);
  let checks = 0;
  const parts = file.statements.map((s) => {
    const code = s.getText();
    const note = noteOf(text, s.getEnd());
    const thrown = note && /^throws (\w+)/.exec(note)?.[1];
    if (thrown) {
      checks += 1;
      return `await __throws(async () => { ${code} }, '${thrown}');`;
    }
    if (!note?.startsWith('=>')) return code;
    checks += 1;
    const value = valueIn(note);
    if (ts.isExpressionStatement(s)) return `__same(${s.expression.getText()}, (${value}));`;
    const name = ts.isVariableStatement(s) ? s.declarationList.declarations[0]?.name : undefined;
    if (!name || !ts.isIdentifier(name)) throw new Error(`nothing to check in: ${code}`);
    return `${code}\n__same(${name.text}, (${value}));`;
  });
  const head = `import { __same, __throws } from '../examples.ts';\n`;
  return { code: `${head}${parts.join('\n')}\nexport {};\n`, checks };
}

export function __same(actual: unknown, shown: unknown): void {
  if (typeof shown === 'object' && shown !== null && !(shown instanceof Uint8Array))
    expect(actual).toMatchObject(shown);
  else expect(actual).toEqual(shown);
}

export async function __throws(run: () => Promise<void>, name: string): Promise<void> {
  const error: unknown = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, `throws ${name}`).toBeInstanceOf(Error);
  expect([(error as Error).name, (error as Error).constructor.name]).toContain(name);
}
