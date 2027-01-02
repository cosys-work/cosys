# The InQ guide

Ten pages, from the first record to an app that people rely on. Read the first two, and then the ones you need. Each page is a program of
its own, and every `ts` example in it is compiled and run by this repository's tests. A comment that begins with `// =>` shows what the line above it gives.

1. [Records](01-records.md): open a database, say what a record holds, write, read, and keep a screen up to date
2. [Asking](02-asking.md): search by value, time and vector, follow links, and know which answers can still change
3. [When many people write](03-merging.md): versions written apart, and records that merge
4. [SQL and tables](04-sql.md): tables in SQLite, Drizzle, Prisma, and SQL that says where an answer came from
5. [Where it is kept](05-storage.md): a folder, SQLite, Postgres, RocksDB, encryption, and several programs at once
6. [Sharing](06-sharing.md): who may write, several devices, a lost phone, and a stolen key
7. [Forgetting and backing up](07-forgetting.md): erase a record, answer a request to erase, and restore
8. [Large records](08-large-records.md): keep only what changed, and read versions as tensors
9. [Agents](09-agents.md): give a language model tools to ask with, and text it can be shown
10. [Going live](10-going-live.md): keys, tests to have, what things cost, and what to do when something is wrong

[Why use InQ](../README.md#why-use-inq) says what you get for it and what it costs. The [reference](reference.md) has every name in the package.

A coding agent reads [the skill](../skills/cosys-inq/SKILL.md) instead, which holds the rules in one file.

## Install

```sh
npm install @cosys/inq @cosys/crypto zod
```

`@cosys/crypto` makes keys. Zod says what a record holds, and Valibot, ArkType, Effect or anything else that follows
[Standard Schema](https://standardschema.dev) does as well. `@cosys/inq/node` needs Node 22.13 or later, for the SQLite that comes with it. The
rest runs wherever JavaScript has Web Crypto.
