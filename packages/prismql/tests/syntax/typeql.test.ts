import { readFileSync } from 'node:fs';
import { expect, expectTypeOf, it } from 'vitest';

import { Typeql, typeqlOf, type AnswersTypeql, type Given, type TypeqlRow } from '../../src/index.ts';

/** What the Rust crate answers, which its own tests hold it to. */
const { cases } = JSON.parse(
  readFileSync(new URL('../../../penlog/vectors/typeql-answers.json', import.meta.url), 'utf8'),
) as { cases: { question: string; given: Given; answer: Record<string, unknown> }[] };

const engine: AnswersTypeql = {
  typeql: async (key, question) => {
    const { text, given } = JSON.parse(JSON.stringify(question)) as Typeql;
    const found = cases.find((x) => x.question === text);
    expect(key).toBe('ana');
    expect(given).toEqual(found?.given);
    return found?.answer;
  },
};
const say = typeqlOf(engine, 'ana');

it('a question goes to the engine as it is written, and its answer comes back as rows', async () => {
  for (const { question, given, answer } of cases) {
    const parsed = Typeql.parse(question, given);
    expect(parsed.text).toBe(question);
    // @ts-expect-error known only at run time
    const said = await say(question, given);
    if ('refused' in answer) {
      expect(said).toEqual({ kind: 'refusal', code: 'bad-request', reason: answer['refused'] });
      continue;
    }
    const vars = answer['vars'] as string[];
    expect(said).toEqual({
      kind: 'response',
      standing: answer['settled'] ? 'settled' : 'as-held',
      value: (answer['rows'] as unknown[][]).map((row) =>
        Object.fromEntries(row.map((x, i) => [vars[i], x])),
      ),
      without: answer['without'],
      unseen: answer['unseen'],
    });
  }
  const said = await say(
    'match $r isa reading, has glucose $g, links (patient: $p); $p has name $name; $g >= 180; select $name, $g;',
  );
  if (said.kind !== 'response') throw new Error(said.reason);
  expect(said.value).toEqual([{ name: 'Asha', g: 190 }]);
  expectTypeOf(said.value).toEqualTypeOf<readonly TypeqlRow[]>();
});

it('a text that could be no question that reads is not sent', async () => {
  const unsent = typeqlOf({ typeql: () => Promise.reject(new Error('it was sent')) }, 'ana');
  const why = async (text: string, given?: Given): Promise<string> => {
    const said = await unsent(text as never, given);
    return said.kind === 'refusal' ? said.reason : 'no refusal';
  };
  expect(await why('')).toMatch(/asks nothing/);
  expect(await why('# match $r isa reading;')).toMatch(/asks nothing/);
  expect(await why('select $r;')).toMatch(/starts with match/);
  expect(await why('define entity person;')).toMatch(/starts with match, and this with define/);
  expect(await why('match $r isa reading')).toMatch(/; is wanted at the end/);
  expect(await why('match { $r isa reading; };}')).toMatch(/} stands where nothing is open/);
  expect(await why('match $r links (patient: $p];')).toMatch(/] stands where \)/);
  expect(await why('match not { $r isa reading;')).toMatch(/} is wanted at the end/);
  expect(await why('match $r has place "home;')).toMatch(/a string is not closed/);
  expect(await why('match $r has place "home\\";')).toMatch(/a string is not closed/);
  expect(await why('match $r has place "home\\')).toMatch(/a string is not closed/);
  expect(await why(`match $r has place "${'\\"'.repeat(200_000)}`)).toMatch(/not closed/);
  for (const write of ['insert $x isa note;', 'delete $r;', 'update $r has a 1;', 'put $r isa a;'])
    expect(await why(`match $r isa reading; # then\n ${write}`)).toMatch(/only reads/);
  expect(await why('given $n: string; match $p has name == $n;')).toMatch(/\$n has no value/);
  expect(await why('match $p has name "x";', { n: 'x' })).toMatch(/does not ask for \$n/);
  for (const n of [Number.NaN, null, ['x']])
    expect(await why('given $n: string; match $p has name == $n;', { n } as never)).toMatch(
      /given.n: is no text/,
    );
});

it('what only looks wrong is let by, for the parser to say', () => {
  for (const text of [
    'match $r has place "a; } insert \\" (";',
    'match $r isa reading; # } "\nselect $r;',
    'match $r has delete $d, links (insert: $p); { $r has update 1; } or { $r isa define; };',
    'match $été has né-le $x;',
  ])
    expect(Typeql.parse(text).text).toBe(text);
  // Nothing is taken for a parsed question but what was parsed.
  // @ts-expect-error not made by `parse`
  const made: Typeql = { text: 'match', given: {}, toJSON: () => ({ text: '', given: {} }) };
  expect(made).not.toBeInstanceOf(Typeql);
});

it('what is no answer is no answer', async () => {
  const good = { vars: ['a'], rows: [[1]], settled: true, without: [], unseen: [] };
  for (const bad of [
    null,
    {},
    { ...good, rows: [[1, 2]] },
    { ...good, rows: [[null]] },
    { ...good, settled: 1 },
    { ...good, unseen: [1] },
  ])
    await expect(typeqlOf({ typeql: async () => bad }, 'ana')('match $a isa b;')).rejects.toThrow(
      /answer/,
    );
});
