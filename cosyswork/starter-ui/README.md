# Your app

A shared list that runs on a computer, in a Tauri window, and on a phone, in NativeScript's own views. Both
run the same model and the same screens. All of it is yours to change.

Each device keeps its own signed rows. Two people pair by passing an invite and comparing a number, and from
then on their devices sync by themselves.

## Run it

Use the package manager you installed with in place of `npm`.

| Command | What it does | What it needs |
| --- | --- | --- |
| `npm run web` | Opens the screens in a browser, at the address it prints. Nothing is kept. | Node.js 22.13 |
| `npm run desktop` | The computer app | Rust, and [what Tauri needs](https://v2.tauri.app/start/prerequisites/) |
| `npm run android`, `npm run ios` | The phone app, on a device or an emulator | [NativeScript's setup](https://docs.nativescript.org/setup/) |
| `npm run relay` | A relay, for devices that cannot reach each other | Node.js 22.13 |
| `npm test` | Every test, with no window and no phone | Node.js 22.13 |

To see it sync on one computer, run `npm run relay` and `npm run web`, and open the page in two windows. In
each, write a name and `ws://localhost:4180` as the relay, and save. Then invite one from the other.

## Where things are

| Folder | What it holds |
| --- | --- |
| `packages/contract` | `Host`: what the app needs from the machine it runs on |
| `packages/sync` | Rows, pairing, sync and mail. It knows nothing about lists |
| `packages/model` | Your app, with no screen: what people write, what they can do, and what a screen shows |
| `packages/ui/src/screens` | The screens, written once |
| `packages/ui/src/kit.ts` | The components screens are made of, drawn twice: in `dom` and in `phone` |
| `packages/host-tauri`, `host-nativescript`, `host-memory` | `Host` on a computer, on a phone, and in memory |
| `packages/bisim` | Gives several systems the same steps, and says where one first differs |
| `apps/desktop`, `apps/phone` | One short file each, which puts a host, the model, a kit and the screens together |
| `apps/relay` | The relay |

`test/boundaries.test.ts` lists what each part may import, and fails when one reaches past that. It is what
keeps the model and the screens able to run in both places.

Keep the name `packages/core` free: NativeScript's Vite setup takes a folder of that name to be its own source.

## Make it yours

1. In `packages/model/src/app.ts`, change the kinds of row in `defineRows`, the intents, and what is worked
   out from the rows. Only its author can replace a row or take it back, so what anyone may change needs a
   row of its own, as `list:mark` is. Set `PASS_ON` to false when people must not get each other's rows
   through a third person, as with anything private.
2. Change the screens. When they need a new component, add it to `kit.ts`. Neither kit compiles until both
   have it.
3. In `test/devices.ts`, describe the new app in `plain`, and its steps in `Step`.
4. Replace `com.example` in `apps/desktop/src-tauri/tauri.conf.json` and `apps/phone/nativescript.config.ts`
   with a domain of yours before anyone installs the app. The key is kept under that name.

## How the tests compare

`test/bisim.test.ts` gives the same random steps to a plain description of the app and to every kind of
screen it has. Each is two people on two devices, who write at the same time and sync now and then. After
every step, both screens and the rows both devices hold must be the ones the description has. When it finds a
sequence that fails, save it as a file in `test/traces`. `BISIM_RUNS=500 npm test` looks harder.

To replace a screen, the model or a store, add the new one to `test/candidates.ts` beside the old one, and
delete the old one when they agree.

## Screens in ReactiveScript

`npx cosyswork new my-app --ui --rx` makes this app with its screens in
[ReactiveScript](https://www.npmjs.com/package/@reactivescript/compiler), a language that compiles to Solid.
They are in `packages/ui/src/screens-rx`, over the same model and the same two kits. The ones in TypeScript
come too, and the tests hold both to the same description. ReactiveScript is experimental, so its version is
fixed in `package.json`. The type checker does not look inside a `.rx` file.

## How devices reach each other

A device tries the other's own addresses first, and then its relay. A computer answers on a port the system
chose the first time. A phone and a browser only dial, so for them, and for two devices on different networks, name a
relay beside your name. When the other device is off, a sealed letter waits for it there.

Rows are encrypted between the two devices and signed by who wrote them, so a relay can read none of them. It
does learn which devices talk, when, and how much. Before others can reach yours, name the keys it serves,
as in `npm run relay -- <key> <key>`, and put it behind HTTPS so that its address starts with `wss://`. Each
device shows its key under People.

## What to know before people rely on it

- The key that signs a person's rows is in the system's keychain. On Android a key in the Keystore encrypts it.
  Losing it loses the identity, so give people a way to back it up.
- The rows are in SQLite and are not encrypted there.
- Someone you stop sharing with keeps what they already have. While others pass rows on, they can still get
  yours from them.
- A phone syncs while the app is open. It gets no push message when something waits for it.
- The tests draw the phone's screens with the real renderer over a document in memory. Try each change on a
  phone too: they cannot show how a view looks, or what NativeScript does with it.
- The phone's icons and settings, in `apps/phone/App_Resources`, are those of NativeScript's blank Solid
  template (Apache-2.0). Replace the icons there, and make the computer's with `npx tauri icon`.
