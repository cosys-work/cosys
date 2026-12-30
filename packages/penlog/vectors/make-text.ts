/**
 * Writes `text.json`: JSON, and the one text that `canonicalJson` gives for it. Ids are hashes
 * of such text. The numbers are those that lie halfway between two texts of the same length, and those
 * where the way a number is written changes.
 *
 *     npx tsx packages/penlog/vectors/make-text.ts
 */

import { writeFileSync } from 'node:fs';

import { canonicalJson } from '@cosys/prismql';

const texts = [
  ...[
    '-0',
    '1.0',
    '-1.5',
    '0.1',
    '1e20',
    '1e21',
    '1.25e21',
    '123456789012345680000',
    '1e-6',
    '1.5e-7',
  ],
  ...['5e-324', '1.7976931348623157e308', '9007199254740993', '0.30000000000000004'],
  ...[
    '-2996071738973.28125',
    '1458907096776186.25',
    '5.9604644775390625e-8',
    '1715082650951405000',
  ],
  '"\\u0000\\u001f\\u007f\\u2028\\b\\t\\n\\f\\r\\"\\\\\\/"',
  '"नमस्ते \\ud83d\\ude00"',
  '{"b":1,"10":1,"9":1,"01":1,"-1":1,"":1,"4294967294":1,"4294967295":1,"a":{"z":[],"y":{}}}',
  '{"\\ufb01":1,"\\ud83d\\ude00":2,"é":3}',
  '{"a":1,"a":2}',
  '{"__proto__":1,"constructor":null}',
  '[ true , false , null , [ ] , { } ]',
];
const pairs = texts.map((json) => ({ json, canonical: canonicalJson(JSON.parse(json)) }));
writeFileSync(new URL('text.json', import.meta.url), `${JSON.stringify(pairs, null, 2)}\n`);
