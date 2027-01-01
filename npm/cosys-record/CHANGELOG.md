# Changelog

A version here is the release of this package that carries the change. Up to 1.3.2 every `@cosys`
package was released at one version. Since then each has its own, and a release of `@cosys/crypto` or
`@cosys/record` gives them all the same one.

## Unreleased

- A new claim, **`agent_for`**: a pseudonym's grant to a program, with the areas it covers and an end date.
  A reader on an older version refuses the row as a shape it does not know.

## 0.6.4

- An erasure receipt may carry `derivedMore`, how many derived artifacts it affected beyond the 64 it names.

## 0.6.2

- The first release npm accepts from the public repository's workflow itself, with no stored token. No
  change in code.

## 0.6.1

- No change here: the `@cosys` packages are released together.

## 0.6.0

- **Breaking: a row no longer carries `glucoseMgdl`, `aiModelId` and `aiSuggestion`.** They were the first
  app's own columns. Leave them out of the rows you make.
- **`registerRowFields`** (`@cosys/record/row-fields`): an app that keeps columns of its own on each row
  registers them, with a schema and the value an absent one reads as, and types them by declaration
  merging. `blankRowFields()` gives them at that value.
- `syncEntrySchema` still parses a row, and is no longer a `ZodObject`: it has no `shape` or `extend`.

## 0.5.1

- The npm package has compiled JavaScript and declarations in `dist/`, so plain Node.js runs it. The
  sources still ship, and React Native reads them.

## 0.5.0

- **One registry per process.** Two installed copies of this package share their kinds, views, roles,
  lenses, import shapes and kept categories, so a kind the app registers is known to `@cosys/peer`
  whichever copy it was given.
- **`asHeld`** (`@cosys/record/as-of`): the line an as-of read by time starts with, which the apps
  write as a JSON line, `{"asHeld": …}`. A cut by stamps
  is what a device held then, read by the times its writers claimed; a read as of a seal, or of
  everything held, has none.
