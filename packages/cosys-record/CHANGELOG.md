# Changelog

Every `@cosys` package is published at one version (`scripts/stage-packages.mjs`), so a version
here is the release that carries the change.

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
