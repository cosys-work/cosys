/** `npm run relay -- [--port 4180] [--folder .relay] [the key of each device it serves]` */
import { parseArgs } from 'node:util';

import { openRelay } from './relay.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { port: { type: 'string', default: '4180' }, folder: { type: 'string', default: '.relay' } },
});
const wrong = positionals.find((key) => !/^[0-9a-f]{64}$/.test(key));
if (wrong) throw new Error(`${wrong} is not a device's key`);
const { port } = await openRelay({ port: Number(values.port), folder: values.folder, serves: positionals.length > 0 ? positionals : null });
console.log(`The relay is at ws://localhost:${port}`);
if (positionals.length === 0) console.log('It serves any device that asks. Name the keys it should serve before others can reach it.');
