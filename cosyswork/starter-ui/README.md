# Your app

A shared list that runs on a computer, in a Tauri window, and on a phone, in NativeScript's own views. Both
run the same model and the same screens. All of it is yours to change.

It keeps signed rows on one device. It does not sync yet; [Add sync](#add-sync) says what is there for it.

## Run it

Use the package manager you installed with in place of `npm`.

| Command | What it does | What it needs |
| --- | --- | --- |
| `npm run web` | Opens the screens in a browser, at the address it prints. Nothing is kept. | Node.js 22.13 |
| `npm run desktop` | The computer app | Rust, and [what Tauri needs](https://v2.tauri.app/start/prerequisites/) |
| `npm run android`, `npm run ios` | The phone app, on a device or an emulator | [NativeScript's setup](https://docs.nativescript.org/setup/) |
| `npm test` | Every test, with no window and no phone | Node.js 22.13 |

## Where things are

| Folder | What it holds |
| --- | --- |
| `packages/contract` | `Host`: the four things the app needs from the machine it runs on |
| `packages/model` | Your app, with no screen: what people write, what they can do, and what a screen shows |
| `packages/ui/src/screens` | The screens, written once |
| `packages/ui/src/kit.ts` | The components screens are made of, drawn twice: in `dom` and in `phone` |
| `packages/host-tauri`, `host-nativescript`, `host-memory` | `Host` on a computer, on a phone, and in memory |
| `apps/desktop`, `apps/phone` | One short file each, which puts a host, the model, a kit and the screens together |

`test/boundaries.test.ts` lists what each part may import, and fails when one reaches past that. It is what
keeps the model and the screens able to run in both places.

Keep the name `packages/core` free: NativeScript's Vite setup takes a folder of that name to be its own source.

## Make it yours

1. In `packages/model/src/app.ts`, change the kinds of row in `defineRows`, the intents, and what is worked
   out from the rows.
2. Change the screens. When they need a new component, add it to `kit.ts`. Neither kit compiles until both
   have it.
3. In `test/screens.test.ts`, describe the new app in `plain`. The tests then use the page and the phone in
   the same way, at random, and compare both with that description after every step. When they find a
   sequence that fails, save it as a file in `test/traces`.
4. Replace `com.example` in `apps/desktop/src-tauri/tauri.conf.json` and `apps/phone/nativescript.config.ts`
   with a domain of yours before anyone installs the app. The key is kept under that name.

## Add sync

The rows have the format `@cosys/peer` carries, signed as `npx cosyswork new` without `--ui` signs them. That
app has pairing, sync and mail for devices that are off, for Node. To bring them here, put a `PeerStore` over the
rows and give `runSession` a connection: a Tauri command on the computer, and a native socket or
[`piroh`](https://crates.io/crates/piroh) on the phone. Every row that arrives must pass `rows.isGenuine` before
it is kept.

## What to know before people rely on it

- The key that signs a person's rows is in the system's keychain. On Android a key in the Keystore encrypts it.
  Losing it loses the identity, so give people a way to back it up.
- The rows are in SQLite and are not encrypted there.
- The tests draw the phone's screens with the real renderer over a document in memory. Try each change on a
  phone too: they cannot show how a view looks, or what NativeScript does with it.
- The phone's icons and settings, in `apps/phone/App_Resources`, are those of NativeScript's blank Solid
  template (Apache-2.0). Replace the icons there, and make the computer's with `npx tauri icon`.
