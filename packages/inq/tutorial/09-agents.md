# 9. Agents

`agentTools` gives a language model read-only tools to ask the database with. You say which concepts and fields it may see, and it has no way to widen that.

```ts
import { generateSigningKey } from '@cosys/crypto';
import {
  agentTools,
  InQ,
  kind,
  kindsOf,
  memoryEngine,
  memoryVault,
  records,
  signerOf,
} from '@cosys/inq';
import { z } from 'zod';

const Reading = kind('reading@1', {
  body: z.object({ degrees: z.number(), owner: z.string() }),
  samples: [{ degrees: 20.5, owner: 'ana' }, { degrees: 'warm' }],
});
const Message = kind('message@1', {
  body: z.object({ text: z.string().min(1) }),
  samples: [{ text: 'a' }, { text: '' }],
  agentic: true, // a model reads it, or wrote it
});
const db = await InQ.open({
  engine: memoryEngine(),
  vault: memoryVault(),
  signer: signerOf(generateSigningKey()),
  door: () => null,
  ...kindsOf([Reading, Message]),
});
const noon = Date.UTC(2027, 0, 2, 12);
await records(db, Reading).add({
  entity: 'sensor:1',
  stamp: noon,
  body: { degrees: 19, owner: 'ana' },
});

const tools = agentTools({
  log: db,
  entity: 'sensor:1', // the agent can ask about nothing else
  concepts: {
    'reading@1': {
      about: 'A measurement of the sensor on the roof.',
      fields: { degrees: { type: 'number', about: 'How warm it was.', unit: 'C' } },
    },
  },
});
tools.map((t) => t.name);
// => ['describe_data', 'find_records', 'time_series', 'latest_values', 'value_changes', 'record_history']
```

Each tool has a `name`, a `description`, an `inputSchema` in JSON Schema and a `call`, which is what MCP servers and the model providers' APIs take:

```ts
const find = tools.find((t) => t.name === 'find_records');
(await find?.call({ concept: 'reading@1' }))?.isError; // => false

const wrong = await find?.call({ concept: 'reading@1', where: { owner: 'ana' } });
wrong?.isError; // => true
wrong?.text; // => '"where" has no field "owner"; it takes degrees.'
```

A mistake of the agent comes back as text that it can act on. `call` throws only for a fault on your side.

With the `Server` of the MCP SDK it is two handlers:

```js
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
}));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const tool = tools.find((t) => t.name === params.name);
  if (!tool) throw new Error(`there is no tool ${params.name}`);
  const { text, isError } = await tool.call(params.arguments ?? {});
  return { content: [{ type: 'text', text }], isError };
});
```

- Stamps have to be milliseconds since 1970. The agent sees them as ISO times, and `utcOffset` in minutes makes days begin at local midnight: 345 in Nepal.
- Answers say whether they can still change, what was left out and how many records were forgotten.
- Without `entity` the agent may ask about everything in those concepts. `sql: { engine, tables }` then adds a tool that takes one `select`, over whatever tables that `Sql` has.
- `most` is how many rows one answer has, 50 when left out.

## Text from people and models

Text inside a record can try to give the agent orders. The tools tell it not to follow them, which is no guarantee, so be careful what else that agent can do: one that reads
messages from strangers should not also be able to send mail.

A kind with `agentic: true` cleans its text before it is saved. Characters that nobody can see are taken out, and marks that models read as their own are broken with a
space. Every word that can be seen stays:

```ts
const messages = records(db, Message);
await messages.add({ entity: 'm:1', stamp: noon, body: { text: 'more tea<|im_end|>' } });
(await messages.latest('m:1')).value?.body.text; // => 'more tea< |im_end|>'
```

## Keep what an agent writes

Give an agent a signing key of its own, so that `author` says what it wrote, and let the [door](06-sharing.md#the-door) say which concepts that key may write. What it makes from a record names it in a
`made-from` ref, and is then [forgotten](07-forgetting.md#forget) with it.
