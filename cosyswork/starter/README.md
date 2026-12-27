# Your app

A small peer review app that runs on two or more devices with no server in the middle. It is here to be
changed: `src/app.ts` says what people write down, and the files in `src/cosy` keep it, sign it and carry
it between devices. All of it is yours.

## Try it on one computer

Give each device its own folder and port, in two terminals:

```sh
npm run app -- --home .device-asha init Asha --port 4101
npm run app -- --home .device-asha invite
```

```sh
npm run app -- --home .device-bina init Bina --port 4102
npm run app -- --home .device-bina join <the invite>
```

Compare the numbers and answer `yes` on both sides. Then leave `serve` running for each, and write:

```sh
npm run app -- --home .device-asha serve
npm run app -- --home .device-asha paper "Snowmelt and spring wells" paper.pdf
npm run app -- --home .device-bina report <paper> revise "Figure 2 has no units."
npm run app -- --home .device-asha read
```

To leave mail for someone whose device is off, run a mailbox on a computer that stays on, with the keys
that `init` printed. Then tell each device where its own mail goes:

```sh
npm run app -- mailbox <bina's key>
npm run app -- --home .device-bina init --mailbox http://<that computer>:4180
```

## Make it yours

1. In `src/app.ts`, list your kinds of row in `defineRows`. Give each a shape, and `travels: false` if it
   must never leave the device.
2. Set `passOn` to false if people should send only what they wrote themselves.
3. Change what `papers` works out from the rows, and the commands in `src/main.ts` that show it.

| File in `src/cosy` | What it does |
| --- | --- |
| `rows.ts` | Signs rows and links each to its author's last, checks the ones that arrive, and replaces or takes back your own |
| `store.ts` | Keeps rows in SQLite and attachments as files |
| `live.ts` | Runs a query again when its answer changes, for a screen to draw from |
| `pairing.ts` | Invites, the number both people compare, and stopping |
| `net.ts` | Connections over TCP |
| `mailbox.ts` | Holds sealed mail for devices that are off |
| `sync.ts` | Live sync, or a letter when the other device does not answer |

`npm test` runs these parts over real sockets and files, then the app as separate processes. Keep it
passing as you change things.

## What to know before people rely on it

- Devices must be able to reach each other: one network, a VPN or a public address. To cross home routers,
  put [`piroh`](https://crates.io/crates/piroh) behind the interface in `net.ts`.
- What is synced is encrypted, but anyone watching the network can see which two keys are talking.
- The mailbox cannot read letters. It can see who writes to whom, and when. Put it behind HTTPS on the open
  internet.
- The file `seed` in a device's folder is that person's identity. Move it to the system's keychain in a
  real app, and give people a way to back it up.
- Someone who passes on another person's rows can leave some out. The author's next row shows it: `gaps`
  names the author, and sync asks everyone for the missing row. If it was the author's newest row, nobody
  can tell. For anything that depends on having them all, have an organizer sign a row that lists them.
- Stopping ends what this device sends and accepts. People keep what they have, and with `passOn` they may
  hear the rest through someone else.
