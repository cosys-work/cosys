---
name: cosys-models
description: Download and check a model that runs on a person's own device with @cosys/models - sizes, SHA-256 digests, a memory and storage gate, Wi-Fi only by default, and carrying on after a dropped connection. Use when an app offers a local model to download, or needs to know whether a device can run one.
---

# @cosys/models

The list of models, and the rules of the download. You supply the network and the folder, and nothing
here opens a connection or runs a model.

```ts
import { downloadModel, downloadRefusal, hostsOf, modelBytes, MODELS, runBytes } from '@cosys/models';

const [gemma, projector] = MODELS;
modelBytes(gemma!); // => 3349516256
projector!.extends === gemma!.id; // => true
runBytes(projector!, MODELS); // => 3906884320

// Your own copy of the files, under the host you chose.
const served = MODELS.map((model) => ({
  ...model,
  files: model.files.map((file) => ({ ...file, url: `https://models.example.org/${file.name}` })),
}));
hostsOf(served); // => ['models.example.org']

const GIB = 1024 ** 3;
const rules = { hosts: hostsOf(served), minRamBytes: 5 * GIB };
const phone = { totalRamBytes: 7.4 * GIB, freeStorageBytes: 40 * GIB };
downloadRefusal(served[0]!, phone, 'wifi', rules); // => null
downloadRefusal(served[0]!, phone, 'metered', rules); // => 'metered'
downloadRefusal(served[0]!, { ...phone, totalRamBytes: 3.7 * GIB }, 'wifi', rules); // => 'device'
```

`downloadModel(model, { store, fetcher, probe, capacity }, rules)` does the download and never throws for a
failed one. It gives `{ ok: true, bytes }`, a `refusal`, or a `failure`:

```ts
const outcome = await downloadModel(
  served[0]!,
  {
    capacity: phone,
    probe: { connection: async () => 'none' },
    fetcher: { download: async () => {} },
    store: {} as Parameters<typeof downloadModel>[1]['store'],
  },
  rules,
);
outcome; // => { ok: false, refusal: 'offline' }
```

## Rules

- Show `modelBytes` before the person agrees, and call `downloadModel` only after they did.
- Pass `allowMetered: true` only for a download the person chose to make on mobile data.
- Write to the address `stagingUriFor` gives, never into the model's own folder. `commit` moves a file
  there after its digest matched.
- Give `hashFile` if the platform can hash a file in native code. In JavaScript, a file of 3 GB takes
  many minutes on a phone.
- After `transport` or `cancelled`, call `downloadModel` again: it carries on from what arrived. After
  `digest` the file was thrown away, so something is wrong with the copy you serve.
- An `onEvent` of type `failed` carries what was thrown. Its message may hold a path, so do not log it whole.
- Call `runBytes` for a model that `extends` another: it needs the files of both.

More: [README](../../README.md).
