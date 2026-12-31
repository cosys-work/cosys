/** The app as people run it: a process for each device, and one for the mailbox. */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = mkdtempSync(join(tmpdir(), 'starter-app-'));
const main = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const tsx = import.meta.resolve('tsx');
const running = new Set<ChildProcess>();
after(() => {
  for (const child of running) child.kill();
  rmSync(root, { recursive: true, force: true });
});

function start(...args: string[]) {
  const child = spawn(process.execPath, ['--import', tsx, main, ...args], { cwd: root });
  running.add(child);
  let output = '';
  let printed = ''; // without the warnings that Node writes beside it
  const heard = new Set<() => void>();
  child.stdout.on('data', (data) => (printed += data));
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (data) => {
      output += data;
      heard.forEach((check) => check());
    });
  const ended = new Promise<string>((done, fail) =>
    child.once('close', (code) => {
      running.delete(child);
      code === 0 ? done(printed) : fail(new Error(`${args.join(' ')}: ${output}`));
    }),
  );
  ended.catch(() => {});
  const says = (pattern: RegExp) =>
    new Promise<RegExpExecArray>((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`no ${pattern} in: ${output}`)), 20_000);
      const check = () => {
        const found = pattern.exec(output);
        if (found) (clearTimeout(timer), heard.delete(check), done(found));
      };
      heard.add(check);
      check();
    });
  const stop = () => new Promise<void>((done) => (child.once('close', () => done()), child.kill()));
  return { ended, says, stop };
}
const freePort = () =>
  new Promise<string>((done) => {
    const server = createServer().listen(0, () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => done(String(port)));
    });
  });

test('two people review a paper, one of them while the other is off', async () => {
  const [ports, mailPort] = [[await freePort(), await freePort()], await freePort()];
  const as = (name: string) => (...args: string[]) => start('--home', join(root, name), ...args);
  const [asha, bina] = [as('asha'), as('bina')];
  await asha('init', 'Asha', '--host', '127.0.0.1', '--port', ports[0]!).ended;
  const named = await bina('init', 'Bina', '--host', '127.0.0.1', '--port', ports[1]!, '--mailbox', `http://127.0.0.1:${mailPort}`).ended;
  await start('mailbox', /key (\w+)/.exec(named)![1]!, '--port', mailPort).says(/Holding mail/);

  const ashaServes = asha('serve');
  await ashaServes.says(/reachable/);
  const inviting = asha('invite', '--yes');
  const [text] = await inviting.says(/^[\w-]{100,}$/m);
  assert.match(await bina('join', text, '--yes').ended, /Paired\.\nAsha: up to date/);
  await inviting.ended;

  writeFileSync(join(root, 'paper.pdf'), 'the manuscript');
  const screen = asha('watch');
  const paper = (await asha('paper', 'Snowmelt and spring wells', join(root, 'paper.pdf')).ended).trim();
  await ashaServes.says(/Bina: is off, so mail is waiting/);

  assert.match(await bina('sync').ended, /Asha: up to date/);
  await bina('draft', paper, 'Ask about the gauge?').ended;
  await bina('report', paper, 'revise', 'Figure 2 has no units.').ended;
  await bina('report', paper, 'accept', 'Units added.').ended;
  assert.match(await asha('report', 'zzzzzz', 'accept', 'x').ended.catch(String), /0 papers match/);
  await bina('sync').ended;
  await screen.says(/Bina: accept\. Units added\./);
  await screen.stop();
  await ashaServes.stop();
  assert.equal(
    await asha('read').ended,
    `${paper}  Snowmelt and spring wells, by Asha\n        Bina: accept. Units added.\n`,
  );
  await asha('stop', 'Bina').ended;
  assert.match(await asha('peers').ended, /stopped/);
});
