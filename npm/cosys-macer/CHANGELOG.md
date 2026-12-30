# Changelog

Every `@cosys` package is published at one version (`scripts/stage-packages.mjs`), so a version
here is the release that carries the change.

## 0.8.0

- **`Archetype` gains `versioned` and `product`, and `Metatype` gains `allOf`**, after the cases there were,
  so what was encoded before keeps its bytes. A product's parts are a list, each with its path.
- **`ConceptRecord` gains `kinds`**, the metatypes and archetypes that users declare. A record without them
  keeps its bytes.

## 0.3.0 (2026-12-26): breaking, while 0.x

- **`SealTerms`' witness is a set with a count**: `{ $: 'witness', need, witnesses }` in place of
  `{ $: 'witness', witness }`. A seal rule appoints several witnesses and needs `need` of them, so a
  `witnessed_time` rule can name timestamp authorities, and no one of several decides alone. The
  validator asks the witnesses to be a set and `need` to run from one to their number. `seal_rule`'s
  encoding changes with it; no row of it exists before the test release.
