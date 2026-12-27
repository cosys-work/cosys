// Checks that the published @cosys/peer makes the token `tests/agreement.rs` holds prelay to.
// Run it where @cosys/peer is installed: node peer-token.mjs <path to agreement.rs>
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const here = createRequire(join(process.cwd(), 'package.json'));
const { relayAccessToken } = await import(pathToFileURL(here.resolve('@cosys/peer')).href);
const test = readFileSync(process.argv[2], 'utf8');
const [, kid, hex] = /const KEYS: &str = "(r1)=([0-9a-f]{64})"/.exec(test);
const [, endpointId] = /let endpoint_id = "([0-9a-f]{64})"/.exec(test);
const [, token] = /let token = "([^"]+)"/.exec(test);

const made = relayAccessToken({ kid, key: Uint8Array.from(Buffer.from(hex, 'hex')) }, endpointId);
if (made !== token) {
  console.error(`@cosys/peer makes ${made}\nprelay is held to ${token}`);
  process.exit(1);
}
console.log('@cosys/peer makes the token prelay takes');
