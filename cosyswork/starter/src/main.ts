import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';

import { papers, passOn, rows } from './app.ts';
import { serveMailbox } from './cosy/mailbox.ts';
import { live } from './cosy/live.ts';
import { invite, join, stopSharing } from './cosy/pairing.ts';
import { openDevice, type Device } from './cosy/rows.ts';
import { answer, cardOf, saveCard, syncAll } from './cosy/sync.ts';

const HELP = `npm run app -- <command>

  init <name>                       name this device
  invite                            let someone pair with it
  join <invite>                     pair with whoever sent you the invite
  serve                             stay reachable, and keep everyone up to date
  sync                              do that once
  peers                             who you paired with
  stop <name>                       stop sharing with someone

  paper <title> <file>              put up a paper
  draft <paper> <text>              a note for yourself, which never leaves this device
  report <paper> <accept|revise|reject> <text>
  read                              the papers and their reports
  watch                             the same, drawn again whenever something changes

  mailbox <key...>                  hold mail for these devices while they are off

  --home <folder>    where this device keeps its key and rows (default .device)
  --port <number>    where it answers (default 4100; a mailbox, 4180)
  --host <address>   with init: how others reach it (default this computer's address)
  --mailbox <url>    with init: where to leave mail for it
  --yes              with invite and join: do not ask about the number (for tests only)
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    home: { type: 'string', default: '.device' },
    port: { type: 'string' },
    host: { type: 'string' },
    mailbox: { type: 'string' },
    yes: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});
const [command, ...args] = positionals;

const lan = () =>
  Object.values(networkInterfaces()).flat().find((at) => at?.family === 'IPv4' && !at.internal)?.address ?? '127.0.0.1';
const need = (value: string | undefined, what: string): string => {
  if (!value) throw new Error(`${what} is missing; see --help`);
  return value;
};
function card(device: Device) {
  const own = cardOf(device, device.key);
  if (!own) throw new Error('name this device first: npm run app -- init <name>');
  return own;
}
/** The end of an id, which is short enough to type. */
const short = (id: string) => id.slice(-6);
function paperOf(device: Device, name: string | undefined) {
  const found = papers(device).filter((paper) => paper.id.endsWith(need(name, 'the paper').toUpperCase()));
  if (found.length !== 1) throw new Error(`${found.length} papers match ${name}`);
  return found[0]!.id;
}
function page(device: Device): string {
  const nameOf = (key: string) => cardOf(device, key)?.name ?? `someone you have not met (${key.slice(0, 8)})`;
  return [
    ...device.store.gaps().map((key) => `Something by ${nameOf(key)} has not arrived yet.`),
    ...papers(device).flatMap(({ id, by, body, reports }) => [
      `${short(id)}  ${body.title}, by ${nameOf(by)}`,
      ...reports.map((report) => `        ${nameOf(report.by)}: ${report.body.advice}. ${report.body.text}`),
    ]),
  ].join('\n');
}
async function compare(digits: string): Promise<boolean> {
  console.log(`Your number is ${digits}`);
  if (values.yes) return true;
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  const reply = await ask.question('Does the other person see the same one? (yes/no) ');
  ask.close();
  return reply.trim().toLowerCase() === 'yes';
}
async function sync(device: Device, onlyNews = false, last = new Map<string, string>()) {
  for (const { peer, how, problem } of await syncAll(device, { passOn })) {
    const line = { live: 'up to date', mail: 'is off, so mail is waiting for them', waiting: `not reached (${problem})` }[how];
    if (!onlyNews || last.get(peer.key) !== line) console.log(`${peer.name}: ${line}`);
    last.set(peer.key, line);
  }
}

const commands: Record<string, (device: Device) => Promise<void> | void> = {
  init(device) {
    const old = cardOf(device, device.key);
    saveCard(device, {
      name: args[0] ?? old?.name ?? need(undefined, 'a name'),
      host: values.host ?? old?.host ?? lan(),
      port: Number(values.port ?? old?.port ?? 4100),
      mailbox: values.mailbox ?? old?.mailbox ?? null,
    });
    console.log(`${card(device).name}, at ${card(device).host}:${card(device).port}\nkey ${device.key}`);
  },
  async invite(device) {
    const { host, port } = card(device);
    const { text, paired } = await invite(device, { host, port }, compare);
    console.log(`Send them this invite. It works once, for five minutes:\n${text}`);
    console.log((await paired) ? 'Paired. Run serve so they can reach you.' : 'Not paired.');
  },
  async join(device) {
    card(device);
    if (!(await join(device, need(args[0], 'the invite'), compare))) return console.log('Not paired.');
    console.log('Paired.');
    await sync(device);
  },
  async serve(device) {
    const { name, port } = card(device);
    await answer(device, port, { passOn });
    console.log(`${name} is reachable on port ${port}`);
    const said = new Map<string, string>();
    for (;;) {
      await sync(device, true, said);
      await new Promise((next) => setTimeout(next, 5_000));
    }
  },
  sync: (device) => sync(device),
  peers(device) {
    for (const { name, key, stopped } of device.store.peers()) console.log(`${name}  ${key}${stopped ? '  (stopped)' : ''}`);
  },
  stop(device) {
    const found = device.store.peers().filter(({ name, key }) => name === args[0] || key === args[0]);
    if (found.length !== 1) throw new Error(`${found.length} people match ${args[0]}; try their key`);
    stopSharing(device, found[0]!.key);
    console.log(`Nothing more goes to ${found[0]!.name}. They keep what they have.`);
  },
  paper(device) {
    const sha256 = createHash('sha256').update(readFileSync(need(args[1], 'the file'))).digest('hex');
    console.log(short(rows.write(device, 'review:paper', { title: need(args[0], 'the title'), sha256 }).id));
  },
  draft(device) {
    rows.write(device, 'review:draft', { paper: paperOf(device, args[0]), text: need(args[1], 'the text') });
  },
  report(device) {
    const paper = paperOf(device, args[0]);
    const advice = args[1] as 'accept';
    const old = rows.current(device, 'review:report').find((r) => r.by === device.key && r.body.paper === paper);
    rows.write(device, 'review:report', { paper, advice, text: need(args[2], 'the text') }, old ? { replaces: old.id } : {});
  },
  read: (device) => console.log(page(device)),
  async watch(device) {
    live(device, () => page(device), (text) => console.log(`${text}\n`));
    await new Promise(() => {}); // until it is interrupted
  },
};

try {
  if (values.help || !command) console.log(HELP);
  else if (command === 'mailbox') {
    if (args.length === 0) throw new Error('name the devices it serves, by key');
    const { port } = await serveMailbox('.mailbox', args, Number(values.port ?? 4180));
    console.log(`Holding mail for ${args.length} devices on port ${port}`);
  } else {
    const run = commands[command];
    if (!run) throw new Error(`no command called ${command}; see --help`);
    const device = openDevice(values.home);
    await run(device);
    device.store.close();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
