# PenLog, one step at a time

Seven short chapters that build one small app: a few people write down the temperature at some sensors, on devices that are often offline. Each chapter is a program of its own, so you can start at the one you need. You should be able to read basic TypeScript.

1. [A first log](01-a-first-log.md): open a folder, say what a record holds, save and read
2. [Asking questions](02-asking-questions.md): which answers can still change, and which cannot
3. [Two devices](03-two-devices.md): write apart, meet, and settle a conflict
4. [Forgetting](04-forgetting.md): destroy a record's key, and say what became of it
5. [A family of devices](05-a-family-of-devices.md): a key for each device, a lost phone, a stolen key
6. [Values that merge](06-values-that-merge.md): sums, unions, and large records that change a little
7. [Before you ship](07-before-you-ship.md): backups, versions of your records, and a list to go through

Then the [README](../README.md) has every part in detail, and [the skill](../skills/cosys-penlog/SKILL.md) has the short form for a coding agent.

A comment that starts with `// =>` shows what the line above it gives, or the part of it that matters. In the CoSys repository, `npx vitest run --project skills` compiles and runs every example here and compares the answers.

## The words

| Word     | What it means                                                                                             |
| -------- | --------------------------------------------------------------------------------------------------------- |
| record   | One signed statement about one thing. It is never changed.                                                |
| concept  | What sort of record it is, with its version, as in `reading@1`.                                           |
| kind     | What you write in code for a concept: its schema and how its records merge.                               |
| entity   | The thing a record is about, such as `sensor:1`. All records about it share the name.                     |
| ref      | A link from a record to another, with a role such as `supersedes`.                                        |
| stamp    | When the author says it was written, in milliseconds. Nobody checks it.                                   |
| tile     | Some records of one concept packed together. Tiles are stored and sent.                                   |
| engine   | The database that holds the log.                                                                          |
| vault    | The store of record keys, apart from the log. Destroying a key erases its record.                         |
| door     | Your function that judges each record, written here or arriving: `null` to take it, or a reason not to.   |
| remote   | A store that passes tiles between devices and holds no log: CouchDB, S3, or another device.               |
| mailbox  | A remote for the devices of one person, which passes the keys too, sealed.                                |
| standing | Whether an answer is `settled`, which no later record takes back, or `as-held`, which one might.          |
| point    | A place in one device's log, to read it as it was then.                                                   |
